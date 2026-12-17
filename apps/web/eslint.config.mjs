/**
 * 只检查 React Hooks 依赖数组的 ESLint 配置。
 *
 * ## 为什么只开这一条规则
 *
 * 2026-12-08 出了个线上 bug：`useCallback` 的依赖漏了 `space`，
 * 结果切 tab 后下载一直发旧空间 → 404「文件不存在」。
 * 这类 bug **TypeScript 查不出来**（变量被正常使用、类型也对），
 * 只有运行到那个交互才暴露，而且症状离根因很远。
 *
 * 但项目没有既有 lint 基线，贸然开全套规则（`eslint:recommended` +
 * a11y + tailwind 插件…）会一次性冒出几百条历史告警，反而没人看。
 *
 * 所以这里**只开 `react-hooks/exhaustive-deps` 与 `rules-of-hooks`**
 * —— 它们抓的正是"闭包捕获了过期值"和"hook 在条件里调用"这两种
 * 一定会变成线上 bug 的写法，且几乎零误报。
 *
 * 不作为 `build` 的前置：会挡住发布。改为独立脚本 `pnpm lint:hooks`，
 * 发版前跑一次。
 */
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default [
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      /**
       * 用 `error` 而不是 `warn`。
       *
       * 这条规则唯一的"误报"场景是：故意用 ref 读取最新值来断开依赖环。
       * 那种写法本身就该加注释说明，加一行 `// eslint-disable-next-line`
       * 比留一条永远没人处理的 warn 更好 —— 告警会被忽略，错误不会。
       */
      'react-hooks/exhaustive-deps': 'error',
    },
  },
];
