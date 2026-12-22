const test = require('node:test');
const assert = require('node:assert');
const { version } = require('../.claude-plugin/plugin.json');
const { hooks } = require('../hooks/hooks.json');

test('every hook status message names the plugin version', () => {
  const messages = Object.values(hooks).flat().flatMap((entry) => entry.hooks)
    .map((hook) => hook.statusMessage).filter((message) => message !== undefined);
  assert.ok(messages.length > 0);
  for (const message of messages) assert.ok(message.split(/\s+/).includes(`${version}...`), `"${message}" does not name ${version}`);
});
