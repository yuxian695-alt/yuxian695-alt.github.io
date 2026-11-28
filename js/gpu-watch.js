// 盯着显卡：iPad 内存紧张时系统会把网页的显卡收回（device lost），WebLLM 会悄悄把模型卸掉。
// 这里把这件事报出来，好让页面自动重新载入模型，而不是每句都报“模型没加载”。
export function watchGPU(report) {
  const A = self.GPUAdapter;
  if (!A || A.prototype.__watched) return;
  A.prototype.__watched = true;
  const orig = A.prototype.requestDevice;
  A.prototype.requestDevice = async function (...args) {
    const device = await orig.apply(this, args);
    device.lost.then((info) => {
      if (info && info.reason === 'destroyed') return; // 正常卸载
      report({ type: 'lost', reason: info?.reason || '', message: String(info?.message || '') });
    });
    try {
      device.addEventListener('uncapturederror', (e) => report({ type: 'error', message: String(e.error?.message || e.error || '') }));
    } catch {}
    return device;
  };
}
