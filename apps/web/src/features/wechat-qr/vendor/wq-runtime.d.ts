/** Emscripten factory for the self-built OpenCV 5.1.0 + wechat_qrcode WASM module. */
declare function createWeChatQRCodeModule(options?: Record<string, unknown>): Promise<any>;
export default createWeChatQRCodeModule;
