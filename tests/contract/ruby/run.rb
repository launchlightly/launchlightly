# Contract test: LaunchDarkly's Ruby server SDK pointed at LaunchLightly (streaming, then polling).
# Run `npm run test:setup` first.
require 'json'
require 'net/http'
require 'ldclient-rb'

S = JSON.parse(File.read(File.join(__dir__, '..', '.state.json')))
$results = []
def check(name, ok, detail = '')
  $results << ok
  puts "#{ok ? 'PASS' : 'FAIL'}  #{name}#{detail.to_s.empty? ? '' : "  (#{detail})"}"
end

def toggle(flag, on)
  uri = URI("#{S['base']}/api/v2/flags/#{S['project']}/#{flag}/environments/#{S['env']}/toggle")
  req = Net::HTTP::Post.new(uri, 'Content-Type' => 'application/json', 'Cookie' => S['cookie'])
  req.body = { on: on }.to_json
  Net::HTTP.start(uri.host, uri.port) { |h| h.request(req) }
end

toggle('spike-flag', true)
logger = Logger.new($stdout); logger.level = Logger::ERROR
user = LaunchDarkly::LDContext.create({ kind: 'user', key: 'ruby-user', email: 'someone@example.com' })
anon = LaunchDarkly::LDContext.create({ kind: 'user', key: 'ruby-anon' })

config = LaunchDarkly::Config.new(base_uri: S['base'], stream_uri: S['base'], events_uri: S['base'],
                                  logger: logger, initial_reconnect_delay: 0.2)
client = LaunchDarkly::LDClient.new(S['sdkKey'], config, 10)
check('streaming client initializes', client.initialized?)
d = client.variation_detail('spike-flag', user, 'fallback')
check('rule match with reason', d.reason.kind == :RULE_MATCH, d.reason.to_s)
check('multivariate string flag', client.variation('checkout-theme', anon, 'x').is_a?(String))
check('number flag', client.variation('max-uploads', anon, -1).is_a?(Numeric))
check('JSON flag', client.variation('banner-config', anon, nil).is_a?(Hash))
before = client.variation('spike-flag', anon, 'fallback')
toggle('spike-flag', false)
changed = false
50.times { sleep 0.1; (changed = true; break) if client.variation('spike-flag', anon, 'fallback') != before }
check('live change arrives over the stream', changed)
state = client.all_flags_state(anon)
check('all flags state', state.valid? && state.values_map.size >= 4, "#{state.values_map.size} flags")
client.track('ruby-metric', anon, nil, 3)
client.flush
client.close

poll = LaunchDarkly::LDClient.new(S['sdkKey'], LaunchDarkly::Config.new(base_uri: S['base'], stream_uri: S['base'], events_uri: S['base'], stream: false, logger: logger), 10)
check('polling client initializes', poll.initialized?)
check('polling sees current value', poll.variation('spike-flag', anon, 'fallback') != before)
poll.close
toggle('spike-flag', true)

passed = $results.count(true)
puts "\n#{passed}/#{$results.size} passed"
exit(passed == $results.size ? 0 : 1)
