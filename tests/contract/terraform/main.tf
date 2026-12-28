# LaunchDarkly's Terraform provider managing a LaunchLightly project. run.sh applies this,
# checks that a second plan has no changes, then destroys everything.
terraform {
  required_providers {
    launchdarkly = { source = "launchdarkly/launchdarkly" }
  }
}

variable "token" { type = string }
variable "api_host" { type = string }
variable "project_key" { type = string }
variable "member_email" { type = string }
# The second apply changes a few things, to exercise updates (JSON Patch).
variable "changed" {
  type    = bool
  default = false
}

provider "launchdarkly" {
  access_token = var.token
  api_host     = var.api_host
}

resource "launchdarkly_project" "shop" {
  key  = var.project_key
  name = "Terraform shop"
  tags = ["terraform"]
  default_client_side_availability = {
    using_environment_id = true
    using_mobile_key     = true
  }
  environments = {
    production = {
      key      = "production"
      name     = "Production"
      color    = "16a34a"
      tags     = ["prod"]
      critical = true
    }
    staging = {
      key   = "staging"
      name  = var.changed ? "Staging 2" : "Staging"
      color = var.changed ? "0ea5e9" : "f59e0b"
    }
    qa = {
      key              = "qa"
      name             = "QA"
      color            = "6366f1"
      secure_mode      = true
      default_ttl      = 5
      require_comments = true
      confirm_changes  = true
      tags             = ["qa"]
    }
  }
}

resource "launchdarkly_feature_flag" "checkout" {
  project_key    = launchdarkly_project.shop.key
  key            = "new-checkout"
  name           = var.changed ? "New checkout (v2)" : "New checkout"
  description    = "Managed by Terraform"
  variation_type = "boolean"
  variations = [
    { value = "true", name = "On" },
    { value = "false", name = "Off" },
  ]
  defaults = {
    on_variation  = 0
    off_variation = 1
  }
  tags      = var.changed ? ["checkout", "terraform", "v2"] : ["checkout", "terraform"]
  temporary = true
  client_side_availability = {
    using_environment_id = true
    using_mobile_key     = false
  }
  custom_properties = {
    "jira.issues" = { name = "Jira issues", value = ["SHOP-1"] }
  }
}

resource "launchdarkly_feature_flag" "theme" {
  project_key    = launchdarkly_project.shop.key
  key            = "checkout-theme"
  name           = "Checkout theme"
  variation_type = "string"
  variations = [
    { value = "classic", name = "Classic" },
    { value = "modern", name = "Modern" },
    { value = "dark" },
  ]
  defaults = {
    on_variation  = 1
    off_variation = 0
  }
}

resource "launchdarkly_segment" "beta" {
  key         = "beta-testers"
  project_key = launchdarkly_project.shop.key
  env_key     = "production"
  name        = "Beta testers"
  description = "People testing new things"
  tags        = ["beta"]
  included    = var.changed ? ["user-1", "user-2", "user-9"] : ["user-1", "user-2"]
  excluded    = ["user-3"]
  included_contexts = [{ context_kind = "organization", values = ["acme"] }]
  rules = [{
    clauses = [{ attribute = "country", op = "in", values = ["NL", "DE"], negate = false }]
  }]
}

resource "launchdarkly_feature_flag_environment" "checkout_prod" {
  flag_id = launchdarkly_feature_flag.checkout.id
  env_key = "production"
  on      = true
  targets = [{ values = var.changed ? ["vip-1", "vip-2", "vip-3"] : ["vip-1", "vip-2"], variation = 0 }]
  context_targets = [{ context_kind = "organization", values = ["acme"], variation = 0 }]
  rules = [
    {
      description = "Beta testers"
      clauses     = [{ attribute = "segmentMatch", op = "segmentMatch", values = [launchdarkly_segment.beta.key], negate = false }]
      variation   = 0
    },
    {
      clauses         = [{ attribute = "email", op = "endsWith", values = ["@example.com"], negate = false }]
      rollout_weights = var.changed ? [100000, 0] : [60000, 40000]
      bucket_by       = "key"
    },
  ]
  fallthrough = {
    variation = 1
  }
  off_variation = 1
}

resource "launchdarkly_feature_flag_environment" "theme_staging" {
  flag_id       = launchdarkly_feature_flag.theme.id
  env_key       = "staging"
  on            = true
  prerequisites = [{ flag_key = launchdarkly_feature_flag.checkout.key, variation = 0 }]
  fallthrough = {
    rollout_weights = [50000, 25000, 25000]
  }
  off_variation = 0
}

resource "launchdarkly_metric" "purchase" {
  project_key = launchdarkly_project.shop.key
  key         = "purchase"
  name        = "Purchase"
  kind        = "custom"
  event_key   = "purchased"
  is_numeric  = false
  tags        = ["terraform"]
}

resource "launchdarkly_custom_role" "toggler" {
  key              = "${var.project_key}-toggler"
  name             = "Production toggler"
  description      = var.changed ? "Can turn production flags on and off (v2)" : "Can turn production flags on and off"
  base_permissions = "reader"
  policy_statements = [{
    effect    = "allow"
    actions   = ["updateOn"]
    resources = ["proj/${launchdarkly_project.shop.key}:env/production:flag/*"]
  }]
}

resource "launchdarkly_team_member" "dev" {
  email        = var.member_email
  first_name   = "Terra"
  last_name    = "Form"
  role         = "reader"
  custom_roles = [launchdarkly_custom_role.toggler.key]
}

resource "launchdarkly_team" "release" {
  key              = "${var.project_key}-release"
  name             = var.changed ? "Release team (v2)" : "Release team"
  description      = "Ships things"
  member_ids       = [launchdarkly_team_member.dev.id]
  maintainers      = []
  custom_role_keys = [launchdarkly_custom_role.toggler.key]
}

resource "launchdarkly_webhook" "audit" {
  url    = "http://127.0.0.1:9/${var.project_key}"
  name   = var.changed ? "Prod flag changes (v2)" : "Prod flag changes"
  tags   = ["terraform"]
  on     = false
  secret = "tf-webhook-secret"
  statements = [{
    actions   = ["*"]
    effect    = "allow"
    resources = ["proj/${launchdarkly_project.shop.key}:env/production:flag/*"]
  }]
}

resource "launchdarkly_audit_log_subscription" "teams" {
  integration_key = "msteams"
  name            = var.changed ? "${var.project_key} Teams (v2)" : "${var.project_key} Teams"
  on              = false
  config          = { url = "https://example.webhook.office.com/${var.project_key}" }
  tags            = ["terraform"]
  statements = [{
    actions   = ["*"]
    effect    = "allow"
    resources = ["proj/${launchdarkly_project.shop.key}:env/*:flag/*"]
  }]
}

resource "launchdarkly_flag_trigger" "kill" {
  project_key     = launchdarkly_project.shop.key
  env_key         = "production"
  flag_key        = launchdarkly_feature_flag.checkout.key
  integration_key = "generic-trigger"
  instructions    = { kind = "turnFlagOff" }
  enabled         = var.changed
}

resource "launchdarkly_destination" "segment" {
  project_key = launchdarkly_project.shop.key
  env_key     = "production"
  name        = var.changed ? "Segment (v2)" : "Segment"
  kind        = "segment"
  on          = false
  tags        = ["terraform"]
  config = {
    write_key            = "tf-segment-write-key"
    user_id_context_kind = "user"
  }
}

output "trigger_url" {
  value     = launchdarkly_flag_trigger.kill.trigger_url
  sensitive = true
}

output "flag_id" { value = launchdarkly_feature_flag.checkout.id }
