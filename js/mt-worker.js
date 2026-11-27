// 翻译模型放在后台线程里跑，界面不卡。
import { WebWorkerMLCEngineHandler } from '../vendor/web-llm/web-llm.js';

const handler = new WebWorkerMLCEngineHandler();
self.onmessage = (msg) => handler.onmessage(msg);
