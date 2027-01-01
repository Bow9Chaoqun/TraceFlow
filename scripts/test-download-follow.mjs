// extension/tracecut/shared/ask.js: a download goes on when the browser stops the extension's background.
import test from 'node:test';
import assert from 'node:assert/strict';
await import('../extension/tracecut/shared/ask.js');
const { ask, follow } = globalThis.traceflowDownloads;
const gone = () => Promise.reject(new Error('A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received'));
function background(answers) {
  const asked = [];
  globalThis.chrome = { runtime: { id: 'x', sendMessage: async message => { asked.push(message); return (answers.shift() || gone)(message); } } };
  return asked;
}
const file = { type: 'DOWNLOAD_VIDEO', url: 'https://cdn/a.mp4', filename: 'a.mp4' };

test('an answer is passed on and nothing is asked twice', async () => {
  const asked = background([async () => ({ ok: false, label: '失败', error: 'x' })]);
  assert.equal((await ask(file)).error, 'x');
  assert.equal(asked.length, 1);
});
test('a download that goes on is followed, not started again', async () => {
  const asked = background([gone, async () => ({ ok: true, downloadId: 7 })]);
  assert.equal((await ask(file)).downloadId, 7);
  assert.deepEqual(asked.map(m => m.type), ['DOWNLOAD_VIDEO', 'FOLLOW_DOWNLOAD']);
  assert.equal(asked[0].requestId, asked[1].requestId);
  assert.equal(asked[1].url, file.url);
});
test('a file that never started is asked for once more, with a new follow-up after that', async () => {
  const asked = background([gone, async () => ({ nothing: true }), async () => ({ ok: true, downloadId: 8 })]);
  assert.equal((await ask(file)).downloadId, 8);
  assert.deepEqual(asked.map(m => m.type), ['DOWNLOAD_VIDEO', 'FOLLOW_DOWNLOAD', 'DOWNLOAD_VIDEO']);
});
const work = { type: 'DOWNLOAD_LOCAL_WORK', url: 'https://www.douyin.com/video/1' };
test('a work stopped halfway through its files is not started again', async () => {
  const asked = background([gone, async () => ({ unknown: true })]);
  const reply = await ask(work);
  assert.equal(reply.ok, false);
  assert.ok(reply.label && !reply.unreachable);
  assert.equal(asked.length, 2);
  assert.equal(asked[1].url, undefined); // the work's page is not a file's address
});
test('a work stopped before its first file is asked for again', async () => {
  const asked = background([gone, async () => ({ nothing: true }), async () => ({ ok: true, downloads: [] })]);
  assert.equal((await ask(work)).ok, true);
  assert.equal(asked.length, 3);
});
test('a TikTok video is followed by its file address', async () => {
  const asked = background([gone, async () => ({ ok: true, downloadId: 9 })]);
  assert.equal((await ask({ type: 'DOWNLOAD_TIKTOK_WORK', url: 'https://www.tiktok.com/@a/video/1', videoUrl: 'https://v16.tiktokcdn.com/x' })).downloadId, 9);
  assert.equal(asked[1].url, 'https://v16.tiktokcdn.com/x');
  assert.equal(asked[1].page, 'https://www.tiktok.com/@a/video/1');
});
test('the menu is asked about by its request alone, not as a new download', async () => {
  const asked = background([gone, async () => ({ ok: true, downloadId: 10 })]);
  assert.equal((await ask({ t: 'tracecut-download', url: 'https://www.instagram.com/reel/A/' })).downloadId, 10);
  assert.equal(asked[1].t, undefined);
  assert.equal(asked[1].requestId, asked[0].requestId);
});
test('a background that never answers is reported as such', async () => {
  background([]);
  const reply = await ask(file);
  assert.equal(reply.ok, false);
  assert.equal(reply.unreachable, true);
});
test('a page that outlived the extension stops asking', async () => {
  const asked = background([]);
  chrome.runtime.id = undefined;
  assert.equal(await follow({ requestId: 'r' }), undefined);
  assert.equal(asked.length, 0);
});
