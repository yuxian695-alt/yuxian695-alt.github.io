"""在 GitHub 的苹果电脑上用真的 Safari 打开网页：测翻译速度/准确度，再模拟一节课截图。

用法：python3 ci/safari_test.py <模型 key>
结果打印在日志里（RESULT_JSON 一行；截图是 base64 的 JPEG，夹在 =====BEGIN/END 中间）。
"""
import base64, json, subprocess, sys, time
from selenium import webdriver

key = sys.argv[1] if len(sys.argv) > 1 else "std"
BASE = "http://localhost:8000/"


def shot(driver, name):
    png = f"/tmp/{name}.png"
    jpg = f"/tmp/{name}.jpg"
    driver.save_screenshot(png)
    subprocess.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "55", "-Z", "1400", png, "--out", jpg], check=False, capture_output=True)
    data = base64.b64encode(open(jpg, "rb").read()).decode()
    print(f"=====BEGIN {name}.jpg")
    for i in range(0, len(data), 4000):
        print(data[i:i + 4000])
    print(f"=====END {name}.jpg", flush=True)


def wait_title(driver, want, timeout):
    t = time.time()
    while time.time() - t < timeout:
        try:
            if driver.title == want:
                return True
            prog = driver.execute_script("return (document.getElementById('prog')||{}).textContent || ''")
            if prog:
                print("  ", prog[:120], flush=True)
        except Exception as e:
            print("  (poll error)", e, flush=True)
        time.sleep(15)
    return False


driver = webdriver.Safari()
driver.set_window_size(1194, 834)  # iPad Pro 11 横屏
try:
    # 1. 能力检查
    driver.get(BASE + "bench.html")
    time.sleep(2)
    caps = driver.execute_script("""
      return (async () => {
        const out = { ua: navigator.userAgent, gpu: 'gpu' in navigator, speech: !!(window.SpeechRecognition || window.webkitSpeechRecognition),
          workerGpu: typeof WorkerNavigator !== 'undefined' && 'gpu' in WorkerNavigator.prototype };
        try { const a = await navigator.gpu.requestAdapter(); out.adapter = !!a; if (a) { out.f16 = a.features.has('shader-f16'); out.maxBuffer = a.limits.maxBufferSize; out.maxStorage = a.limits.maxStorageBufferBindingSize; } } catch (e) { out.err = String(e); }
        return JSON.stringify(out);
      })();
    """)
    print("CAPS", caps, flush=True)

    # 2. 测速
    driver.get(BASE + f"bench.html?auto&model={key}")
    ok = wait_title(driver, "DONE", 50 * 60)
    res = driver.execute_script("return JSON.stringify(window.__bench || null)")
    print("RESULT_JSON " + (res or "null"), flush=True)
    log = driver.execute_script("return document.getElementById('log').textContent")
    print("LOG", log, flush=True)
    shot(driver, f"bench-{key}")

    # 3. 模拟一节课（假的“老师说话”，真的断句和翻译）
    if res and json.loads(res).get("ok"):
        driver.get(BASE + f"index.html?demo&auto&model={key}")
        time.sleep(150)
        st = driver.execute_script("const s = window.__state(); return JSON.stringify({ready: s.ready, inWorker: s.inWorker, loadMs: s.loadMs, lines: s.lines.map(l => ({t: l.t, ko: l.ko, zh: l.zh})), timings: s.timings})")
        print("DEMO_JSON " + st, flush=True)
        shot(driver, f"demo-{key}")
finally:
    driver.quit()
