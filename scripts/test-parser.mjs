import { _internal as I } from '../index.mjs';
import assert from 'node:assert';
const ok = (label, fn) => { try { fn(); console.log('PASS', label); } catch (e) { console.log('FAIL', label, '-', e.message); process.exitCode = 1; } };

ok('纯 JSON', () => assert.deepEqual(I.parseToolCalls('{"tool_calls":[{"name":"list_dir","arguments":{"dir":"/var/log"}}]}'), [{ name: 'list_dir', arguments: { dir: '/var/log' } }]));
ok('markdown 围栏', () => assert.deepEqual(I.parseToolCalls('```json\n{"tool_calls":[{"name":"read_file","arguments":{"path":"/a.txt"}}]}\n```'), [{ name: 'read_file', arguments: { path: '/a.txt' } }]));
ok('前后带解释', () => assert.deepEqual(I.parseToolCalls('好的：\n{"tool_calls":[{"name":"run_bash","arguments":{"cmd":"ls"}}]}\n还要吗？'), [{ name: 'run_bash', arguments: { cmd: 'ls' } }]));
ok('无工具调用', () => assert.equal(I.parseToolCalls('HELLO'), null));
ok('arguments 是字符串', () => assert.deepEqual(I.parseToolCalls('{"tool_calls":[{"name":"x","arguments":"{\\"a\\":1}"}]}'), [{ name: 'x', arguments: { a: 1 } }]));
ok('多工具', () => assert.equal(I.parseToolCalls('{"tool_calls":[{"name":"a","arguments":{}},{"name":"b","arguments":{}}]}').length, 2));
