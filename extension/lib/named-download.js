// Another extension that listens for file names makes the browser drop the name given to downloads.download().
// Answering the same event keeps it. The listener exists only while a download of ours is starting, because
// a permanent one would do the same to everybody else's downloads.
let waiting = 0;
const names = new Map(); // download ID -> file name
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function answer(item, suggest) {
  if (item.byExtensionId !== chrome.runtime.id) { suggest(); return false; }
  (async () => {
    // The event can come just before download() hands over the ID.
    for (let tries = 0; tries < 20 && !names.has(item.id); tries++) await pause(50);
    const filename = names.get(item.id);
    if (filename) suggest({ filename, conflictAction: 'uniquify' }); else suggest();
  })();
  return true;
}

export async function namedDownload(options) {
  const event = chrome.downloads.onDeterminingFilename;
  if (!event || !options.filename) return chrome.downloads.download(options);
  if (!waiting++) event.addListener(answer);
  const release = () => { if (!--waiting) event.removeListener(answer); };
  try {
    const id = await chrome.downloads.download(options);
    names.set(id, options.filename);
    // The name is settled once the server has answered, some time after download() has returned.
    settled(id).finally(() => { names.delete(id); release(); });
    return id;
  } catch (error) {
    release();
    throw error;
  }
}

async function settled(id) {
  for (let tries = 0; tries < 80; tries++) {
    const [item] = await chrome.downloads.search({ id }).catch(() => []);
    if (!item || item.filename || item.state !== 'in_progress') return;
    await pause(250);
  }
}
