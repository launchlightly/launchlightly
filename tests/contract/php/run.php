<?php
// Contract test: LaunchDarkly's PHP server SDK pointed at LaunchLightly. PHP has no stream: it fetches
// flags per request from /sdk/flags/{key}, and sends events to /bulk.
// Run `npm run test:setup` first, then `composer install` in this folder.
require __DIR__ . '/vendor/autoload.php';

use LaunchDarkly\LDClient;
use LaunchDarkly\LDContext;

$S = json_decode(file_get_contents(__DIR__ . '/../.state.json'), true);
$results = [];
function check(array &$results, string $name, bool $ok, string $detail = ''): void {
    $results[] = $ok;
    echo ($ok ? 'PASS' : 'FAIL') . "  $name" . ($detail !== '' ? "  ($detail)" : '') . "\n";
}
function toggle(array $S, string $flag, bool $on): void {
    $ctx = stream_context_create(['http' => ['method' => 'POST', 'header' => "Content-Type: application/json\r\nCookie: {$S['cookie']}\r\n", 'content' => json_encode(['on' => $on])]]);
    file_get_contents("{$S['base']}/api/v2/flags/{$S['project']}/$flag/environments/{$S['env']}/toggle", false, $ctx);
}

toggle($S, 'spike-flag', true);
$logger = new \Monolog\Logger('ld', [new \Monolog\Handler\NullHandler()]);
$client = new LDClient($S['sdkKey'], ['base_uri' => $S['base'], 'events_uri' => $S['base'], 'logger' => $logger, 'cache' => null]);
$user = LDContext::builder('php-user')->set('email', 'someone@example.com')->build();
$anon = LDContext::create('php-anon');

$d = $client->variationDetail('spike-flag', $user, 'fallback');
check($results, 'rule match with reason', $d->getReason()->getKind() === 'RULE_MATCH', json_encode($d->getReason()));
check($results, 'multivariate string flag', is_string($client->variation('checkout-theme', $anon, 1)));
check($results, 'number flag', is_numeric($client->variation('max-uploads', $anon, 'x')));
check($results, 'JSON flag', is_array($client->variation('banner-config', $anon, null)));
$before = $client->variation('spike-flag', $anon, 'fallback');
toggle($S, 'spike-flag', false);
usleep(300000);
check($results, 'a change shows on the next request', $client->variation('spike-flag', $anon, 'fallback') !== $before);
$state = $client->allFlagsState($anon);
check($results, 'all flags state', $state->isValid() && count($state->toValuesMap()) >= 4, count($state->toValuesMap()) . ' flags');
$client->track('php-metric', $anon, null, 2);
$client->flush();
toggle($S, 'spike-flag', true);

$passed = count(array_filter($results));
echo "\n$passed/" . count($results) . " passed\n";
exit($passed === count($results) ? 0 : 1);
