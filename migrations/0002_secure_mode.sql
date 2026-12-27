-- Secure mode needs the SDK key itself (LaunchDarkly's SDKs sign context keys with it),
-- so new and rotated SDK keys are also stored encrypted with a key derived from SESSION_SECRET.
ALTER TABLE sdk_keys ADD COLUMN secret_enc TEXT;
