// 翻译模型放在后台线程里跑，界面不卡。
import { WebWorkerMLCEngineHandler } from '../vendor/web-llm/web-llm.js';
import { watchGPU } from './gpu-watch.js';

// 显卡出事时借“载入进度”这条消息通道告诉页面（WebLLM 不认识别的消息种类）
watchGPU((info) => self.postMessage({ kind: 'initProgressCallback', content: { progress: -1, text: '__gpu__' + JSON.stringify(info) } }));

const handler = new WebWorkerMLCEngineHandler();
self.onmessage = (msg) => handler.onmessage(msg);
