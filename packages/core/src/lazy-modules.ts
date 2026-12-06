/**
 * Large libraries that only a few actions use (AI SDKs, image processing, email parsing and sending). They load on
 * first use instead of with every page: everything in @asr/core is imported by every server route, so loading them
 * eagerly made every cold start pay for them (several hundred ms of module loading).
 */
export const loadOpenAI = () => import("openai");
export const loadAnthropic = () => import("@anthropic-ai/sdk").then((m) => m.default);
export const loadSharp = () => import("sharp").then((m) => m.default);
export const loadNodemailer = () => import("nodemailer").then((m) => m.default);
export const loadMailparser = () => import("mailparser");
