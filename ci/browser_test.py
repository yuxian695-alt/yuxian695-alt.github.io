"""在 GitHub 的苹果电脑上用真浏览器打开网页测试。

用法：python3 ci/browser_test.py <safari|chrome> <模型 key> [worker | noworker | ctx=0&shots=0 …]
- 先测能力（有没有 WebGPU / 语音识别）
- 再跑 bench.html：加载模型、翻 24 句，打印 RESULT_JSON
- 再跑 index.html?demo：模拟老师说话（真的断句、真的翻译），打印 DEMO_JSON
GitHub 的苹果电脑是虚拟机，Safari 拿不到显卡；Chrome 能用虚拟机的 Metal 显卡，所以翻译在 Chrome 里测。
速度不代表 iPad，只用来确认整条流程能跑通。
"""
import json, sys, time
from selenium import webdriver

browser = sys.argv[1]
key = sys.argv[2] if len(sys.argv) > 2 else "std"
mode = sys.argv[3] if len(sys.argv) > 3 else "worker"
extra = "" if mode in ("worker", "") else "&" + mode  # 比如 noworker、ctx=0&shots=0
import os
BASE = os.environ.get("BASE_URL") or "http://localhost:8000/"

if browser == "chrome":
    o = webdriver.ChromeOptions()
    for a in ["--enable-unsafe-webgpu", "--ignore-gpu-blocklist", "--window-size=1194,900", "--no-first-run"]:
        o.add_argument(a)
    driver = webdriver.Chrome(options=o)
else:
    driver = webdriver.Safari()
    driver.set_window_size(1194, 900)
driver.set_script_timeout(120)


def js(code):
    return driver.execute_script(code)


def wait(cond, timeout, every=15, show="(document.getElementById('prog')||{}).textContent || ''"):
    t = time.time()
    while time.time() - t < timeout:
        try:
            if js("return " + cond):
                return True
            s = js("return " + show)
            if s:
                print("  ", str(s)[:160], flush=True)
        except Exception as e:
            print("  (poll error)", str(e)[:200], flush=True)
        time.sleep(every)
    return False


try:
    driver.get(BASE + "bench.html")
    time.sleep(2)
    caps = driver.execute_async_script("""
      const done = arguments[arguments.length - 1];
      (async () => {
        const out = { ua: navigator.userAgent, gpu: 'gpu' in navigator, speech: !!(window.SpeechRecognition || window.webkitSpeechRecognition),
          workerGpu: typeof WorkerNavigator !== 'undefined' && 'gpu' in WorkerNavigator.prototype, share: !!navigator.share, wakeLock: 'wakeLock' in navigator };
        try { const a = await navigator.gpu.requestAdapter(); out.adapter = !!a; if (a) { out.f16 = a.features.has('shader-f16'); out.maxBuffer = a.limits.maxBufferSize; out.maxStorage = a.limits.maxStorageBufferBindingSize; } } catch (e) { out.err = String(e); }
        return JSON.stringify(out);
      })().then(done, e => done(String(e)));
    """)
    print("CAPS", browser, caps, flush=True)
    has_gpu = json.loads(caps).get("adapter")

    if has_gpu:
        driver.get(BASE + f"bench.html?auto&model={key}{extra}")
        wait("document.title === 'DONE'", 50 * 60)
        print("RESULT_JSON " + (js("return JSON.stringify(window.__bench || null)") or "null"), flush=True)
        print("LOG", js("return document.getElementById('log').textContent"), flush=True)
        print("ERRORS", js("return JSON.stringify(window.__errors)"), flush=True)

    # 模拟一节课。没显卡时只测识别→断句→记录这一段（Safari 的 JS 兼容性）
    driver.get(BASE + f"index.html?demo&auto&model={key}{extra}")
    if "simlost" in mode:
        # 第 4 句出来后模拟模型被系统卸掉，看后面的句子能不能自动恢复翻译
        wait("window.__state && window.__state().lines.length >= 4", 8 * 60, 5, "''")
        js("window.__simulateLost()")
        print("SIMULATED LOST at", js("return window.__state().lines.length"), flush=True)
    wait("window.__state && window.__state().lines.length >= 12 && window.__state().lines.every(l => l.zh || !window.__state().ready)", 8 * 60, 10,
         "window.__state ? window.__state().lines.length + ' lines, ready=' + window.__state().ready : ''")
    time.sleep(5)
    st = js("const s = window.__state(); return JSON.stringify({ready: s.ready, inWorker: s.inWorker, loadMs: s.loadMs, loadError: s.loadError, lines: s.lines.map(l => ({t: l.t, ko: l.ko, zh: l.zh})), timings: s.timings, status: document.getElementById('statusText').textContent, mt: document.getElementById('mtStatus').textContent, errors: window.__errors})")
    print("DEMO_JSON " + st, flush=True)
    # 记录页能打开、能导出成 Markdown
    js("document.getElementById('btnRecords').click()")
    time.sleep(2)
    print("RECORDS", js("return document.getElementById('recList').innerText"), flush=True)
finally:
    driver.quit()
