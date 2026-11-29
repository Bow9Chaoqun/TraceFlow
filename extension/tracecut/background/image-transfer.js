const PlatformMedia = createTraceCutPlatformMedia();
// An offscreen document owns each object URL until Edge finishes saving the file.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.tab || message.target !== 'image-transfer') return;
  if (message.release) {
    URL.revokeObjectURL(message.release);
    return;
  }
  (async () => {
    const response = await PlatformMedia.request(message.url,message.platform);
    let blob = await response.blob();
    const bytes = new Uint8Array(await blob.slice(0,64).arrayBuffer());
    let ext = PlatformMedia.suffix(bytes);
    if (['heic','heif'].includes(ext) && message.platform === 'xiaohongshu' && new URL(message.url).hostname === 'ci.xiaohongshu.com') {
      const jpegUrl = new URL(message.url);
      jpegUrl.search = 'imageView2/2/format/jpg';
      try {
        const jpeg = await (await PlatformMedia.request(jpegUrl.href, message.platform)).blob();
        if (PlatformMedia.suffix(new Uint8Array(await jpeg.slice(0,16).arrayBuffer())) === 'jpg') {
          blob = jpeg;
          ext = 'jpg';
        }
      } catch { /* Keep the original image if the CDN cannot convert this image. */ }
    }
    if (ext === 'mp4') throw new Error('作品图片返回了视频文件');
    return {url:URL.createObjectURL(blob),ext};
  })().then(reply,error => reply({error:error.message}));
  return true;
});
