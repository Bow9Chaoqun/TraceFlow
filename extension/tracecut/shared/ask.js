// Asks the background to download, and keeps hold of the download when the browser stops the background meanwhile.
// The browser carries on with the file then, but the answer never comes: the file is there and the page says it failed.
(() => {
  const LOST = '扩展后台中断了，请先看浏览器下载列表，没有这个文件再重试';
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const send = message => chrome.runtime.sendMessage(message);

  // The download that belongs to requestId (or, before the background noted it, the newest one of this address).
  // Resolves to its outcome, to null when nothing had started,
  // and to undefined when the background does not answer.
  async function follow(about) {
    for (let silent = 0; silent < 5; silent++) {
      if (!chrome.runtime?.id) return undefined;
      await wait(silent ? 1000 : 300);
      const asked = Date.now();
      const reply = await send({ ...about, t: undefined, type: 'FOLLOW_DOWNLOAD' }).catch(() => undefined);
      if (reply) return reply.nothing ? null : reply;
      // It listened for a while and was stopped again: a long download may see that several times.
      if (Date.now() - asked > 3000) silent = -1;
    }
    return undefined;
  }

  async function ask(message) {
    message = { ...message, requestId: crypto.randomUUID() };
    const since = Date.now();
    for (let tries = 0; ; tries++) {
      const reply = await send(message).catch(() => undefined);
      if (reply) return reply;
      // url: the file's own address, where it is known. The address of a work's page names the work only.
      const isFile = message.type === 'DOWNLOAD_VIDEO';
      const found = await follow({ ...message, since, page: message.page || (isFile ? '' : message.url), url: isFile ? message.url : message.videoUrl });
      // Files had been started and nobody can say how many: asking again would save some of them twice.
      if (found?.unknown) return { ok: false, label: LOST };
      if (found) return found;
      if (found === undefined || tries) return { ok: false, label: LOST, unreachable: found === undefined };
    }
  }

  globalThis.traceflowDownloads = { ask, follow };
})();
