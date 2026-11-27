"""查每个模型实际要下载多少（从 Hugging Face 的 tensor-cache.json 加起来）。"""
import json, sys, urllib.request

for mid in sys.argv[1:]:
    url = f"https://huggingface.co/mlc-ai/{mid}/resolve/main/tensor-cache.json"
    try:
        d = json.load(urllib.request.urlopen(url, timeout=60))
        total = sum(r["nbytes"] for r in d["records"])
        print(f"SIZE {mid} {total/1e6:.0f} MB in {len(d['records'])} files", flush=True)
    except Exception as e:
        print(f"SIZE {mid} ERROR {e}", flush=True)
