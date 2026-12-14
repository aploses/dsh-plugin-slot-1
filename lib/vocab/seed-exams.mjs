// 原生适配版：只内置四级词库（4,491 词）。
// 原包的 seed-exams.mjs 是 2.65 MB 的六/考研/托福/GRE/雅思考纲表；
// 手机上没必要背这么大一坨，且 App 侧视图只看当前一张卡。
// 保留同名导出，让 library.mjs 不用改一行 —— 切到这些库时如实降级成「本机未内置」。
export const SEED_CET6 = [];
export const SEED_KAOYAN = [];
export const SEED_TOEFL = [];
export const SEED_GRE = [];
export const SEED_IELTS = [];
export const SEED_EXAM_COUNTS = { SEED_CET6: 0, SEED_KAOYAN: 0, SEED_TOEFL: 0, SEED_GRE: 0, SEED_IELTS: 0 };
