# 课堂同传（网页版）

在 iPad 的 Safari 里打开 https://yuxian695-alt.github.io/ ，把韩语课堂讲话实时翻译成中文。

- 识别：Safari 自带的语音识别（韩语，需要联网）。
- 翻译：在 iPad 上用 WebGPU 跑 Qwen 小模型（WebLLM），第一次用时下载一次，以后从本机读。
- 记录：存在这台 iPad 的浏览器里，可以搜索、加星、导出 Markdown。不上传。
- `bench.html`：在这台设备上测翻译速度和准确度。

开发：`node --test tests/*.test.mjs` 跑断句规则测试；`.github/workflows/safari-test.yml` 在 GitHub 的苹果电脑上用真浏览器跑整条流程。
第三方：`vendor/web-llm/`（Apache-2.0，见其 LICENSE）。
