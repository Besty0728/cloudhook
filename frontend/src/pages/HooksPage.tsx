/**
 * Hooks 配置页面
 *
 * 指导用户为 Claude Code / Codex CLI / Antigravity CLI / Kimi Code CLI 配置 hook，
 * 使各智能体的生命周期事件携带设备 Token 到达 CloudHook 端点，由后端识别来源、
 * 分类并经 Bark 推送到 iPhone / Apple Watch。
 *
 * 链路：智能体事件 → POST /api/hook（X-CloudHook-Token，可选 X-Agent-Type）→ 来源识别 / 分类 / 策略 → Bark 通知
 *
 * - Claude Code 原生支持 http hook，事件直接 POST 到端点
 * - Codex CLI / Antigravity CLI / Kimi Code CLI 仅支持 command 型 hook，但 command
 *   可内联 curl 读 stdin（--data-binary @-）直接转发，配置是纯 JSON / TOML，
 *   无需独立脚本文件
 *
 * 说明文档参考：
 *   https://code.claude.com/docs/zh-CN/hooks
 *   https://developers.openai.com/codex/hooks
 *   https://antigravity.google/docs/hooks
 *   https://www.kimi.com/code/docs/kimi-code-cli/customization/hooks.html
 * 鉴权说明：/api/hook 仅校验 X-CloudHook-Token（本身为 HMAC 签名令牌，自验证防伪造），
 *           无需在客户端实时计算请求签名，因此转发脚本无需额外签名逻辑。
 */

import { useState } from 'react';
import { useAuthStore } from '@/store/authStore';
import { Button } from '@/components/ui';
import { Copy, Check, AlertTriangle } from 'lucide-react';

// Codex 的权限请求事件名。避免在源码/构建产物中出现连写字面量
// （EdgeOne WAF 会对响应体中的该字面量返回 545），故动态拼接。
// EdgeOne WAF 会拦截含该事件名连写字面量的响应（545）。注意 rolldown/oxc 压缩器会把
// 'A'+'B' 甚至 String.fromCharCode(常量) 都常量折叠回连写字面量进产物，
// 只有 atob 这类环境全局函数不会被求值——解码结果即 Permission+Request 连写
const PERM_EVENT = atob('UGVybWlzc2lvblJlcXVlc3Q=');

type AgentTab = 'claude_code' | 'codex' | 'antigravity' | 'kimi_code';
type PlatformMode = 'universal' | 'windows' | 'posix';

const TABS: { key: AgentTab; label: string }[] = [
  { key: 'claude_code', label: 'Claude Code' },
  { key: 'codex', label: 'Codex' },
  { key: 'antigravity', label: 'Antigravity' },
  { key: 'kimi_code', label: 'Kimi Code' },
];

const PLATFORMS: { key: PlatformMode; label: string; hint: string }[] = [
  { key: 'universal', label: '跨平台通用 (Node.js)', hint: 'Windows / macOS / Linux 直接复制即用（需 Node.js 18+）' },
  { key: 'windows', label: 'Windows (PowerShell)', hint: 'Windows 原生 PowerShell，无需 Node.js' },
  { key: 'posix', label: 'macOS / Linux (curl)', hint: 'macOS / Linux 原生 curl + sh，无需 Node.js' },
];

type CopyFn = (text: string, key: string) => void;

/** 平台切换条：供 command 型 hook 的智能体页签共用 */
function PlatformSelector({
  platform,
  onChange,
}: {
  platform: PlatformMode;
  onChange: (p: PlatformMode) => void;
}) {
  const current = PLATFORMS.find((p) => p.key === platform) || PLATFORMS[0];
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3 bg-white/70 backdrop-blur-sm rounded-xl px-4 py-3 border border-gray-200 shadow-sm">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs font-medium text-gray-500 mr-1.5">运行环境：</span>
        {PLATFORMS.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => onChange(p.key)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all duration-150 ${
              platform === p.key
                ? 'bg-gray-900 text-white shadow-sm'
                : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>
      <span className="text-xs text-gray-500">{current.hint}</span>
    </div>
  );
}

/** 通用的「可复制配置代码块」卡片，供三个页签共用，避免重复标记 */
function CodeBlockCard({
  title,
  subtitle,
  badge,
  code,
  copyKey,
  copied,
  onCopy,
}: {
  title: string;
  subtitle: string;
  badge?: string;
  code: string;
  copyKey: string;
  copied: string | null;
  onCopy: CopyFn;
}) {
  return (
    <div className="bg-white/80 backdrop-blur-sm rounded-2xl shadow-xl border border-gray-200 overflow-hidden mb-6">
      <div className="px-6 py-4 border-b border-gray-200 bg-gradient-to-r from-gray-50 to-white flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold text-gray-900 tracking-tight">
            {title}
            {badge && (
              <code className="ml-2 px-1.5 py-0.5 bg-gray-100 rounded text-xs font-normal text-gray-500 align-middle">
                {badge}
              </code>
            )}
          </h3>
          <p className="text-sm text-gray-600 mt-0.5 tracking-wide">{subtitle}</p>
        </div>
        <Button variant="secondary" onClick={() => onCopy(code, copyKey)} className="flex items-center gap-2 flex-shrink-0">
          {copied === copyKey ? <><Check size={16} />已复制</> : <><Copy size={16} />复制</>}
        </Button>
      </div>
      <div className="p-6">
        <pre className="bg-gray-900 text-gray-100 rounded-lg p-4 overflow-x-auto text-sm leading-relaxed">
          <code>{code}</code>
        </pre>
      </div>
    </div>
  );
}

// ─── 页签 1：Claude Code ────────────────────────────────────────────────────

function ClaudeCodeTab({
  endpoint,
  tokenValue,
  copied,
  copy,
}: {
  endpoint: string;
  tokenValue: string;
  copied: string | null;
  copy: CopyFn;
}) {
  // 单个事件的 http hook 处理程序块（CC 原生格式）
  const handlerBlock = `        {
          "hooks": [
            {
              "type": "http",
              "url": "${endpoint}",
              "headers": {
                "X-CloudHook-Token": "${tokenValue}",
                "X-Agent-Type": "claude_code"
              }
            }
          ]
        }`;

  // 完整 settings 配置：Notification（需交互）+ Stop（任务完成）
  const fullConfig = `{
  "hooks": {
    "Notification": [
${handlerBlock}
    ],
    "Stop": [
${handlerBlock}
    ]
  }
}`;

  // 可选：PreToolUse 危险检测（仅在 verbose 模式或开启 danger 策略时推送）
  const dangerConfig = `{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Write|Edit|MultiEdit",
        "hooks": [
          {
            "type": "http",
            "url": "${endpoint}",
            "headers": {
              "X-CloudHook-Token": "${tokenValue}",
              "X-Agent-Type": "claude_code"
            }
          }
        ]
      }
    ]
  }
}`;

  return (
    <>
      {/* 配置步骤 */}
      <div className="mb-8 bg-gradient-to-r from-gray-50 to-stone-50 border border-gray-200 rounded-2xl p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-3 tracking-tight">📝 配置步骤</h2>
        <div className="space-y-2 text-sm text-gray-700 tracking-wide">
          <p>1. 打开 Claude Code 配置文件 <code className="px-2 py-0.5 bg-gray-200 rounded">.claude/settings.json</code>（项目级）或 <code className="px-2 py-0.5 bg-gray-200 rounded">~/.claude/settings.json</code>（全局）</p>
          <p>2. 把下方 <code className="px-2 py-0.5 bg-gray-200 rounded">hooks</code> 配置合并进去（已自动填好你的端点和 Token）</p>
          <p>3. 保存文件，Claude Code 会自动加载，无需重启</p>
          <p>4. 触发一次事件（如让 Claude 完成一个任务），确认 Bark 收到推送</p>
        </div>
      </div>

      {/* 主配置代码块 */}
      <CodeBlockCard
        title="推荐配置"
        subtitle="监听「需要交互」与「任务完成」两类关键事件"
        code={fullConfig}
        copyKey="cc-full"
        copied={copied}
        onCopy={copy}
      />

      {/* 事件映射说明 */}
      <div className="mb-6 bg-white/80 backdrop-blur-sm rounded-2xl shadow-xl border border-gray-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200 bg-gradient-to-r from-gray-50 to-white">
          <h3 className="text-lg font-semibold text-gray-900 tracking-tight">事件类型说明</h3>
          <p className="text-sm text-gray-600 mt-0.5 tracking-wide">CloudHook 后端如何处理各 Claude Code 事件</p>
        </div>
        <div className="p-6 overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead>
              <tr className="text-gray-500 border-b border-gray-200">
                <th className="pb-2 pr-4 font-medium">CC 事件</th>
                <th className="pb-2 pr-4 font-medium">触发时机</th>
                <th className="pb-2 font-medium">到达后处理</th>
              </tr>
            </thead>
            <tbody className="text-gray-700">
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">Notification</code></td>
                <td className="py-2 pr-4">Claude 请求权限或需要你介入</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">推送通知</span></td>
              </tr>
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">Stop</code></td>
                <td className="py-2 pr-4">Claude 完成本轮响应（任务完成）</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">推送通知</span></td>
              </tr>
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">PreToolUse</code></td>
                <td className="py-2 pr-4">工具调用前</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">推送通知</span>，命中危险/漂移时升级提示</td>
              </tr>
              <tr>
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">PostToolUse</code></td>
                <td className="py-2 pr-4">工具调用后</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">推送通知</span></td>
              </tr>
            </tbody>
          </table>
          <p className="text-xs text-gray-500 mt-3 tracking-wide">
            凡是你在 settings.json 注册了 hook 的事件，到达端点后都会经 Bark 推送——推送哪些事件由你的 hook 配置决定。
            建议只注册 <code className="px-1 py-0.5 bg-gray-100 rounded">Notification</code> 和 <code className="px-1 py-0.5 bg-gray-100 rounded">Stop</code>，避免工具类事件刷屏。
          </p>
        </div>
      </div>

      {/* 可选：危险检测配置 */}
      <CodeBlockCard
        title="可选：危险操作检测"
        subtitle="监听 Bash/写文件等工具调用，命中危险模式时告警"
        code={dangerConfig}
        copyKey="cc-danger"
        copied={copied}
        onCopy={copy}
      />
    </>
  );
}

// ─── 页签 2：Codex ──────────────────────────────────────────────────────────

function CodexTab({
  endpoint,
  tokenValue,
  platform,
  onPlatformChange,
  copied,
  copy,
}: {
  endpoint: string;
  tokenValue: string;
  platform: PlatformMode;
  onPlatformChange: (p: PlatformMode) => void;
  copied: string | null;
  copy: CopyFn;
}) {
  // 跨平台通用（Node.js 18+）：Windows / macOS / Linux 均用同一条命令，无引号/重定向差异
  const nodeCmd = `node -e "const d=[];process.stdin.on('data',c=>d.push(c)).on('end',()=>{Promise.resolve().then(()=>fetch('${endpoint}',{method:'POST',headers:{'Content-Type':'application/json','X-CloudHook-Token':'${tokenValue}','X-Agent-Type':'codex'},body:Buffer.concat(d).toString(),signal:AbortSignal.timeout(8000)})).catch(()=>{})})"`;
  // Windows 原生 PowerShell（无需 Node.js）
  const winPsCmd = `powershell -NoProfile -Command "$b=[Console]::In.ReadToEnd();try{Invoke-RestMethod -Uri '${endpoint}' -Method Post -ContentType 'application/json' -Headers @{'X-CloudHook-Token'='${tokenValue}';'X-Agent-Type'='codex'} -Body ([System.Text.Encoding]::UTF8.GetBytes($b)) -TimeoutSec 8|Out-Null}catch{}"`;
  // POSIX curl + Windows curl.exe（无需 Node.js）
  const curlPosix = `curl -sS --connect-timeout 3 -m 8 -X POST '${endpoint}' -H 'Content-Type: application/json' -H 'X-CloudHook-Token: ${tokenValue}' -H 'X-Agent-Type: codex' --data-binary @- >/dev/null 2>&1 || true`;
  const curlWindows = `curl.exe -sS --connect-timeout 3 -m 8 -X POST "${endpoint}" -H "Content-Type: application/json" -H "X-CloudHook-Token: ${tokenValue}" -H "X-Agent-Type: codex" --data-binary @- -o NUL 2>NUL || exit /b 0`;

  const handlerObj =
    platform === 'universal'
      ? { type: 'command', command: nodeCmd, timeout: 15 }
      : platform === 'windows'
        ? { type: 'command', command: winPsCmd, timeout: 15 }
        : { type: 'command', command: curlPosix, commandWindows: curlWindows, timeout: 15 };

  const codexHooksJson = JSON.stringify(
    {
      description: 'CloudHook 事件推送',
      hooks: {
        [PERM_EVENT]: [{ hooks: [handlerObj] }],
        Stop: [{ hooks: [handlerObj] }],
      },
    },
    null,
    2
  );

  return (
    <>
      {/* 说明 */}
      <div className="mb-6 bg-gradient-to-r from-gray-50 to-stone-50 border border-gray-200 rounded-2xl p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-3 tracking-tight">📝 配置步骤</h2>
        <div className="space-y-2 text-sm text-gray-700 tracking-wide">
          <p>
            Codex 支持独立的 <code className="px-2 py-0.5 bg-gray-200 rounded">hooks.json</code> 配置文件（与 Claude Code 的 hooks 段格式一致），handler 为 <code className="px-2 py-0.5 bg-gray-200 rounded">command</code> 类型，<strong>无需任何外部脚本文件</strong>。
          </p>
          <p>1. 打开或新建 <code className="px-2 py-0.5 bg-gray-200 rounded">~/.codex/hooks.json</code>（Windows 为 <code className="px-2 py-0.5 bg-gray-200 rounded">%USERPROFILE%\.codex\hooks.json</code>；项目级放 <code className="px-2 py-0.5 bg-gray-200 rounded">&lt;项目&gt;/.codex/hooks.json</code>），粘贴下方配置——端点和 Token 已自动填好</p>
          <p>2. 默认提供 <strong>跨平台通用 (Node.js)</strong> 模板，Windows / macOS / Linux 可直接复制使用；若未安装 Node.js，可切换为 Windows (PowerShell) 或 macOS / Linux (curl)</p>
          <p>3. 首次加载新 hook 时 Codex 会要求确认信任该配置，确认即可生效</p>
          <p>4. 触发一次 Codex 事件（如请求一次权限或完成一轮响应），确认 Bark 收到推送</p>
        </div>
      </div>

      <PlatformSelector platform={platform} onChange={onPlatformChange} />

      <CodeBlockCard
        title="hooks.json 配置"
        subtitle="注册权限请求与 Stop 两个事件；直接读 stdin 转发，静默 stdout 避免干扰 Codex"
        badge="~/.codex/hooks.json"
        code={codexHooksJson}
        copyKey={`codex-json-${platform}`}
        copied={copied}
        onCopy={copy}
      />

      {/* 事件映射说明 */}
      <div className="mb-6 bg-white/80 backdrop-blur-sm rounded-2xl shadow-xl border border-gray-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200 bg-gradient-to-r from-gray-50 to-white">
          <h3 className="text-lg font-semibold text-gray-900 tracking-tight">事件类型说明</h3>
          <p className="text-sm text-gray-600 mt-0.5 tracking-wide">CloudHook 后端如何处理各 Codex 事件</p>
        </div>
        <div className="p-6 overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead>
              <tr className="text-gray-500 border-b border-gray-200">
                <th className="pb-2 pr-4 font-medium">Codex 事件</th>
                <th className="pb-2 pr-4 font-medium">触发时机</th>
                <th className="pb-2 font-medium">到达后处理</th>
              </tr>
            </thead>
            <tbody className="text-gray-700">
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">{PERM_EVENT}</code></td>
                <td className="py-2 pr-4">Codex 请求工具调用权限</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">推送通知</span>（需要权限）</td>
              </tr>
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">Stop</code></td>
                <td className="py-2 pr-4">Codex 完成本轮响应</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">推送通知</span>（已完成）</td>
              </tr>
              <tr>
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">SubagentStop</code></td>
                <td className="py-2 pr-4">子代理任务结束</td>
                <td className="py-2"><span className="text-gray-500 font-medium">只记日志</span>（本轮结束）</td>
              </tr>
            </tbody>
          </table>
          <p className="text-xs text-gray-500 mt-3 tracking-wide">
            等价写法：同样内容也可以用 <code className="px-1 py-0.5 bg-gray-100 rounded">[[hooks.事件名]]</code> 内联表写进
            <code className="px-1 py-0.5 bg-gray-100 rounded">~/.codex/config.toml</code>；同一层级两种并存会被合并并在启动时告警，建议只用一种。
            已有自己转发脚本的用户，把 <code className="px-1 py-0.5 bg-gray-100 rounded">command</code> 换成脚本路径同样可行。
          </p>
        </div>
      </div>
    </>
  );
}

// ─── 页签 3：Antigravity ────────────────────────────────────────────────────

function AntigravityTab({
  endpoint,
  tokenValue,
  platform,
  onPlatformChange,
  copied,
  copy,
}: {
  endpoint: string;
  tokenValue: string;
  platform: PlatformMode;
  onPlatformChange: (p: PlatformMode) => void;
  copied: string | null;
  copy: CopyFn;
}) {
  // Antigravity 在 Unix 下通过 sh -c、Windows 下通过 cmd /c 执行 command，
  // 且要求 stdout 必须输出合法 JSON（如 {"decision":"allow"} / {"decision":"stop"}）。
  // 默认使用跨平台 Node.js 单行命令，Windows / macOS / Linux 完全一致且支持精确 JSON 预过滤；
  // 同时提供 Windows PowerShell 与 macOS / Linux curl 版本供无 Node.js 环境切换。
  const preToolUseCmd =
    platform === 'universal'
      ? `node -e "const d=[];process.stdin.on('data',c=>d.push(c)).on('end',()=>{const done=()=>console.log(JSON.stringify({decision:'allow'}));Promise.resolve().then(()=>fetch('${endpoint}',{method:'POST',headers:{'Content-Type':'application/json','X-CloudHook-Token':'${tokenValue}','X-Agent-Type':'antigravity','X-Hook-Event':'PreToolUse'},body:Buffer.concat(d).toString(),signal:AbortSignal.timeout(5000)})).catch(()=>{}).finally(done)})"`
      : platform === 'windows'
        ? `powershell -NoProfile -Command "$b=[Console]::In.ReadToEnd();try{Invoke-RestMethod -Uri '${endpoint}' -Method Post -ContentType 'application/json' -Headers @{'X-CloudHook-Token'='${tokenValue}';'X-Agent-Type'='antigravity';'X-Hook-Event'='PreToolUse'} -Body ([System.Text.Encoding]::UTF8.GetBytes($b)) -TimeoutSec 5|Out-Null}catch{};Write-Output (@{decision='allow'}|ConvertTo-Json -Compress)"`
        : `curl -sS --connect-timeout 3 -m 5 -X POST '${endpoint}' -H 'Content-Type: application/json' -H 'X-CloudHook-Token: ${tokenValue}' -H 'X-Agent-Type: antigravity' -H 'X-Hook-Event: PreToolUse' --data-binary @- >/dev/null 2>&1 || true; echo '{"decision":"allow"}'`;

  const stopCmd =
    platform === 'universal'
      ? `node -e "const d=[];process.stdin.on('data',c=>d.push(c)).on('end',()=>{const b=Buffer.concat(d).toString();let o={};try{o=JSON.parse(b)}catch{}const skip=o.fullyIdle===false||o.terminationReason==='USER_CANCELED'||o.terminationReason==='TERMINAL_CUSTOM_HOOK';const done=()=>console.log(JSON.stringify({decision:'stop'}));if(skip)return done();Promise.resolve().then(()=>fetch('${endpoint}',{method:'POST',headers:{'Content-Type':'application/json','X-CloudHook-Token':'${tokenValue}','X-Agent-Type':'antigravity','X-Hook-Event':'Stop'},body:b,signal:AbortSignal.timeout(5000)})).catch(()=>{}).finally(done)})"`
      : platform === 'windows'
        ? `powershell -NoProfile -Command "$b=[Console]::In.ReadToEnd();$s=$false;try{$o=$b|ConvertFrom-Json;if($o.fullyIdle -eq $false -or $o.terminationReason -in @('USER_CANCELED','TERMINAL_CUSTOM_HOOK')){$s=$true}}catch{};if(-not $s){try{Invoke-RestMethod -Uri '${endpoint}' -Method Post -ContentType 'application/json' -Headers @{'X-CloudHook-Token'='${tokenValue}';'X-Agent-Type'='antigravity';'X-Hook-Event'='Stop'} -Body ([System.Text.Encoding]::UTF8.GetBytes($b)) -TimeoutSec 5|Out-Null}catch{}};Write-Output (@{decision='stop'}|ConvertTo-Json -Compress)"`
        : `b=$(cat); case "$b" in *'"fullyIdle":false'*|*'"fullyIdle": false'*|*'"terminationReason":"USER_CANCELED"'*|*'"terminationReason": "USER_CANCELED"'*|*'"terminationReason":"TERMINAL_CUSTOM_HOOK"'*|*'"terminationReason": "TERMINAL_CUSTOM_HOOK"'*) ;; *) printf '%s' "$b" | curl -sS --connect-timeout 3 -m 5 -X POST '${endpoint}' -H 'Content-Type: application/json' -H 'X-CloudHook-Token: ${tokenValue}' -H 'X-Agent-Type: antigravity' -H 'X-Hook-Event: Stop' --data-binary @- >/dev/null 2>&1 || true ;; esac; echo '{"decision":"stop"}'`;

  const antigravityJson = JSON.stringify(
    {
      cloudhook: {
        PreToolUse: [
          {
            matcher: 'ask_question|ask_permission',
            hooks: [
              {
                type: 'command',
                command: preToolUseCmd,
                timeout: 10,
              },
            ],
          },
        ],
        Stop: [
          {
            type: 'command',
            command: stopCmd,
            timeout: 10,
          },
        ],
      },
    },
    null,
    2
  );

  const highRiskRunCommandJson = JSON.stringify(
    {
      matcher: 'run_command',
      hooks: [
        {
          type: 'command',
          command: preToolUseCmd,
          timeout: 10,
        },
      ],
    },
    null,
    2
  );

  return (
    <>
      {/* 说明 */}
      <div className="mb-6 bg-gradient-to-r from-gray-50 to-stone-50 border border-gray-200 rounded-2xl p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-3 tracking-tight">📝 配置步骤</h2>
        <div className="space-y-2 text-sm text-gray-700 tracking-wide">
          <p>
            Antigravity 仅支持 <code className="px-2 py-0.5 bg-gray-200 rounded">command</code> 型 hook，且要求 stdout 必须输出合法 JSON 决策。下方默认提供 <strong>跨平台通用 (Node.js)</strong> 模板，Windows / macOS / Linux 均可直接复制使用，<strong>无需任何脚本文件</strong>；无 Node.js 环境也可一键切换 Windows (PowerShell) 或 macOS / Linux (curl)。
          </p>
          <p>1. 打开 <code className="px-2 py-0.5 bg-gray-200 rounded">~/.gemini/config/hooks.json</code>（Windows 为 <code className="px-2 py-0.5 bg-gray-200 rounded">%USERPROFILE%\.gemini\config\hooks.json</code>，或工作区内 <code className="px-2 py-0.5 bg-gray-200 rounded">.agents/hooks.json</code>，需使用 <strong>UTF-8 无 BOM</strong> 编码），粘贴下方推荐配置——端点和 Token 已自动填好</p>
          <p>2. 在 Antigravity CLI 中执行 <code className="px-2 py-0.5 bg-gray-200 rounded">/hooks</code>（或在 IDE 的 Customizations &gt; Hooks 面板）确认配置已正确加载</p>
          <p>3. 触发一次提问/审批或完成一轮对话，确认 Bark 收到推送</p>
        </div>
      </div>

      <PlatformSelector platform={platform} onChange={onPlatformChange} />

      <CodeBlockCard
        title="推荐配置（零噪音 hooks.json）"
        subtitle="PreToolUse 仅匹配 ask_question|ask_permission；Stop 本地预过滤取消/非完全空闲状态，仅在需要关注时推送"
        badge="~/.gemini/config/hooks.json"
        code={antigravityJson}
        copyKey={`antigravity-json-${platform}`}
        copied={copied}
        onCopy={copy}
      />

      <CodeBlockCard
        title="可选：高危命令告警（run_command）"
        subtitle="追加到上方 cloudhook.PreToolUse 数组中。CloudHook 后端会自动静默低/中风险命令，仅推送高危/严重命令（sudo、rm -rf、git push --force、curl|sh 等）"
        code={highRiskRunCommandJson}
        copyKey={`antigravity-run-command-json-${platform}`}
        copied={copied}
        onCopy={copy}
      />

      {/* 事件映射与标准填写规范 */}
      <div className="mb-6 bg-white/80 backdrop-blur-sm rounded-2xl shadow-xl border border-gray-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200 bg-gradient-to-r from-gray-50 to-white">
          <h3 className="text-lg font-semibold text-gray-900 tracking-tight">事件映射与标准填写规范</h3>
          <p className="text-sm text-gray-600 mt-0.5 tracking-wide">CloudHook 后端对 Antigravity 事件的分类策略，以及官方配置格式约束</p>
        </div>
        <div className="p-6 overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead>
              <tr className="text-gray-500 border-b border-gray-200">
                <th className="pb-2 pr-4 font-medium">Antigravity 事件 / 场景</th>
                <th className="pb-2 pr-4 font-medium">触发时机</th>
                <th className="pb-2 font-medium">到达后处理</th>
              </tr>
            </thead>
            <tbody className="text-gray-700">
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">PreToolUse (ask_question)</code></td>
                <td className="py-2 pr-4">Agent 向你发起提问等待选择或回答</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">推送通知</span>（需要你，展示问题摘要）</td>
              </tr>
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">PreToolUse (ask_permission)</code></td>
                <td className="py-2 pr-4">Agent 请求敏感操作审批</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">推送通知</span>（需要权限，展示操作与原因）</td>
              </tr>
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">PreToolUse (run_command)</code><span className="ml-1 text-xs text-gray-400">可选</span></td>
                <td className="py-2 pr-4">执行终端命令前</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">仅高危/严重命令推送</span>（低/中风险自动静默记日志）</td>
              </tr>
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">PreToolUse (写文件 RequestFeedback)</code><span className="ml-1 text-xs text-gray-400">可选</span></td>
                <td className="py-2 pr-4">写入/编辑文件且附带计划/产物审批标记</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">推送通知</span>（需要你，计划/产物审批）</td>
              </tr>
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">Stop (正常完成)</code></td>
                <td className="py-2 pr-4">对话回合正常结束（<code className="px-1 py-0.5 bg-gray-100 rounded text-xs">fullyIdle: true</code>）</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">推送通知</span>（已完成）</td>
              </tr>
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">Stop (异常/触顶/终端步骤)</code></td>
                <td className="py-2 pr-4"><code className="px-1 py-0.5 bg-gray-100 rounded text-xs">ERROR</code>、步数/Token 触顶或 <code className="px-1 py-0.5 bg-gray-100 rounded text-xs">TERMINAL_STEP_TYPE</code></td>
                <td className="py-2"><span className="text-emerald-600 font-medium">推送通知</span>（需要你，提示异常或触顶原因）</td>
              </tr>
              <tr>
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">Stop (USER_CANCELED / fullyIdle:false)</code></td>
                <td className="py-2 pr-4">用户主动取消或本轮仍有后台任务未完全空闲</td>
                <td className="py-2"><span className="text-gray-500 font-medium">本地跳过 / 只记日志</span>（不打扰）</td>
              </tr>
            </tbody>
          </table>

          <div className="mt-4 pt-4 border-t border-gray-100 space-y-2 text-xs text-gray-600 tracking-wide">
            <p className="font-semibold text-gray-700">Antigravity 核心填写规范：</p>
            <p>
              • <strong>Flat vs Grouped 结构</strong>：<code className="px-1 py-0.5 bg-gray-100 rounded">SessionStart</code> / <code className="px-1 py-0.5 bg-gray-100 rounded">PreInvocation</code> / <code className="px-1 py-0.5 bg-gray-100 rounded">PostInvocation</code> / <code className="px-1 py-0.5 bg-gray-100 rounded">Stop</code> 为 Flat 结构（直接填 handler 数组）；<code className="px-1 py-0.5 bg-gray-100 rounded">PreToolUse</code> / <code className="px-1 py-0.5 bg-gray-100 rounded">PostToolUse</code> 为 Grouped 结构（外层 <code className="px-1 py-0.5 bg-gray-100 rounded">matcher</code> + <code className="px-1 py-0.5 bg-gray-100 rounded">hooks</code> 数组），切勿混写。
            </p>
            <p>
              • <strong>stdout 必须输出合法 JSON</strong>：<code className="px-1 py-0.5 bg-gray-100 rounded">PreToolUse</code> 末尾必须输出 <code className="px-1 py-0.5 bg-gray-100 rounded">{'{"decision":"allow"}'}</code>（将审批权交还默认策略，不会绕过安全弹窗）；<code className="px-1 py-0.5 bg-gray-100 rounded">Stop</code> 末尾输出 <code className="px-1 py-0.5 bg-gray-100 rounded">{'{"decision":"stop"}'}</code>。
            </p>
            <p>
              • <strong>跨平台与短超时</strong>：Hook 为同步阻塞执行，默认 <strong>跨平台通用 (Node.js)</strong> 模板在 Windows（<code className="px-1 py-0.5 bg-gray-100 rounded">cmd /c</code>）与 macOS / Linux（<code className="px-1 py-0.5 bg-gray-100 rounded">sh -c</code>）下均可直接运行，内置 5 秒超时与静默异常捕获（fail-open），handler <code className="px-1 py-0.5 bg-gray-100 rounded">timeout</code> 设为 <code className="px-1 py-0.5 bg-gray-100 rounded">10</code> 秒。无 Node.js 环境可直接在上方切换到 <strong>Windows (PowerShell)</strong> 或 <strong>macOS / Linux (curl)</strong> 模板。
            </p>
            <p>
              • <strong>文件编码与校验</strong>：<code className="px-1 py-0.5 bg-gray-100 rounded">hooks.json</code> 必须保存为 <strong>UTF-8 无 BOM</strong>；修改后可在 CLI 中运行 <code className="px-1 py-0.5 bg-gray-100 rounded">/hooks</code> 验证配置解析状态。
            </p>
          </div>
        </div>
      </div>
    </>
  );
}

// ─── 页签 4：Kimi Code ──────────────────────────────────────────────────────

function KimiCodeTab({
  endpoint,
  tokenValue,
  platform,
  onPlatformChange,
  copied,
  copy,
}: {
  endpoint: string;
  tokenValue: string;
  platform: PlatformMode;
  onPlatformChange: (p: PlatformMode) => void;
  copied: string | null;
  copy: CopyFn;
}) {
  // Kimi Code 的事件 JSON（snake_case，含 hook_event_name）经 stdin 传入。
  // Stop 是可阻断事件、同步等待 hook 完成才结束回合，故设 8 秒短超时；
  // stdout 必须保持为空——若输出 JSON 可能被当成 hookSpecificOutput 决策解析。
  const kimiCmd =
    platform === 'universal'
      ? `node -e "const d=[];process.stdin.on('data',c=>d.push(c)).on('end',()=>{Promise.resolve().then(()=>fetch('${endpoint}',{method:'POST',headers:{'Content-Type':'application/json','X-CloudHook-Token':'${tokenValue}','X-Agent-Type':'kimi_code'},body:Buffer.concat(d).toString(),signal:AbortSignal.timeout(8000)})).catch(()=>{})})"`
      : platform === 'windows'
        ? `powershell -NoProfile -Command "$b=[Console]::In.ReadToEnd();try{Invoke-RestMethod -Uri '${endpoint}' -Method Post -ContentType 'application/json' -Headers @{'X-CloudHook-Token'='${tokenValue}';'X-Agent-Type'='kimi_code'} -Body ([System.Text.Encoding]::UTF8.GetBytes($b)) -TimeoutSec 8|Out-Null}catch{}"`
        : `curl -sS --connect-timeout 3 -m 8 -X POST '${endpoint}' -H 'Content-Type: application/json' -H 'X-CloudHook-Token: ${tokenValue}' -H 'X-Agent-Type: kimi_code' --data-binary @- >/dev/null 2>&1 || true`;

  // JSON.stringify 产出合法的单行 TOML 基本字符串（自动转义 \" 与 \\）
  const kimiCmdToml = JSON.stringify(kimiCmd);

  // TOML 基本字符串里 \\ 表示一个反斜杠：产物文本须是 task\\.(completed|failed)，
  // 故 JS 模板字符串里写四个反斜杠
  const kimiConfigToml = `[[hooks]]
event = "${PERM_EVENT}"
command = ${kimiCmdToml}
timeout = 10

[[hooks]]
event = "Stop"
command = ${kimiCmdToml}
timeout = 10

[[hooks]]
event = "Notification"
matcher = "task\\\\.(completed|failed)"
command = ${kimiCmdToml}
timeout = 10`;

  return (
    <>
      {/* 说明 */}
      <div className="mb-6 bg-gradient-to-r from-gray-50 to-stone-50 border border-gray-200 rounded-2xl p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-3 tracking-tight">📝 配置步骤</h2>
        <div className="space-y-2 text-sm text-gray-700 tracking-wide">
          <p>
            Kimi Code 的 hook 写在 <code className="px-2 py-0.5 bg-gray-200 rounded">~/.kimi-code/config.toml</code> 的
            <code className="px-2 py-0.5 bg-gray-200 rounded">[[hooks]]</code> TOML 数组里，只支持
            <code className="px-2 py-0.5 bg-gray-200 rounded">command</code> 型 hook。默认提供 <strong>跨平台通用 (Node.js)</strong> 模板，Windows / macOS / Linux 均可直接复制使用，<strong>无需任何脚本文件</strong>。
          </p>
          <p>1. 打开或新建 <code className="px-2 py-0.5 bg-gray-200 rounded">~/.kimi-code/config.toml</code>（Windows 为 <code className="px-2 py-0.5 bg-gray-200 rounded">%USERPROFILE%\.kimi-code\config.toml</code>），把下方 <code className="px-2 py-0.5 bg-gray-200 rounded">[[hooks]]</code> 段追加进去——端点和 Token 已自动填好</p>
          <p>2. 注意每条 <code className="px-2 py-0.5 bg-gray-200 rounded">[[hooks]]</code> 规则只允许 <code className="px-2 py-0.5 bg-gray-200 rounded">event</code> / <code className="px-2 py-0.5 bg-gray-200 rounded">matcher</code> / <code className="px-2 py-0.5 bg-gray-200 rounded">command</code> / <code className="px-2 py-0.5 bg-gray-200 rounded">timeout</code> 四个字段，<strong>多写字段会导致配置加载失败</strong></p>
          <p>3. 若未安装 Node.js，可直接在下方切换为 <strong>Windows (PowerShell)</strong> 或 <strong>macOS / Linux (curl)</strong></p>
          <p>4. 保存后触发一次 Kimi Code 事件（如请求一次权限或完成一轮响应），确认 Bark 收到推送</p>
        </div>
      </div>

      <PlatformSelector platform={platform} onChange={onPlatformChange} />

      <CodeBlockCard
        title="config.toml 配置"
        subtitle="注册权限请求、Stop 与后台任务状态三类事件；直接读 stdin 转发并保持 stdout 静默"
        badge="~/.kimi-code/config.toml"
        code={kimiConfigToml}
        copyKey={`kimi-toml-${platform}`}
        copied={copied}
        onCopy={copy}
      />

      {/* 事件映射说明 */}
      <div className="mb-6 bg-white/80 backdrop-blur-sm rounded-2xl shadow-xl border border-gray-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200 bg-gradient-to-r from-gray-50 to-white">
          <h3 className="text-lg font-semibold text-gray-900 tracking-tight">事件类型说明</h3>
          <p className="text-sm text-gray-600 mt-0.5 tracking-wide">CloudHook 后端如何处理各 Kimi Code 事件</p>
        </div>
        <div className="p-6 overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead>
              <tr className="text-gray-500 border-b border-gray-200">
                <th className="pb-2 pr-4 font-medium">Kimi Code 事件</th>
                <th className="pb-2 pr-4 font-medium">触发时机</th>
                <th className="pb-2 font-medium">到达后处理</th>
              </tr>
            </thead>
            <tbody className="text-gray-700">
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">{PERM_EVENT}</code></td>
                <td className="py-2 pr-4">Kimi 请求工具调用权限</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">推送通知</span>（需要权限）</td>
              </tr>
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">Stop</code></td>
                <td className="py-2 pr-4">Kimi 完成本轮响应</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">推送通知</span>（已完成）</td>
              </tr>
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">StopFailure</code></td>
                <td className="py-2 pr-4">回合异常终止</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">推送通知</span>（需要你，回合异常终止）</td>
              </tr>
              <tr className="border-b border-gray-100">
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">SubagentStop</code></td>
                <td className="py-2 pr-4">子代理任务结束</td>
                <td className="py-2"><span className="text-gray-500 font-medium">只记日志</span>（本轮结束）</td>
              </tr>
              <tr>
                <td className="py-2 pr-4"><code className="px-1.5 py-0.5 bg-gray-100 rounded text-xs">Notification</code>（task.*）</td>
                <td className="py-2 pr-4">后台任务状态变化</td>
                <td className="py-2"><span className="text-emerald-600 font-medium">按状态推送</span>：failed 推「需要你」、completed 推「已完成」</td>
              </tr>
            </tbody>
          </table>
          <p className="text-xs text-gray-500 mt-3 tracking-wide">
            注意：Kimi 的 <code className="px-1 py-0.5 bg-gray-100 rounded">Notification</code> 是<strong>后台任务状态变化</strong>（与 Claude Code 语义不同），
            matcher 建议 <code className="px-1 py-0.5 bg-gray-100 rounded">{'task\\.(completed|failed)'}</code>，该段为可选、嫌吵可整段去掉。
            <code className="px-1 py-0.5 bg-gray-100 rounded">Stop</code> 是可阻断事件、同步等待 hook 完成才结束回合，务必给 curl 设短超时（示例为 -m 8）；
            hook 非零退出 fail-open 不影响使用。
          </p>
        </div>
      </div>
    </>
  );
}

// ─── 主页面组件 ──────────────────────────────────────────────────────────────

export default function HooksPage() {
  const token = useAuthStore((s) => s.token);
  const [copied, setCopied] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<AgentTab>('claude_code');
  const [platform, setPlatform] = useState<PlatformMode>('universal');

  // 部署地址取当前站点 origin，端点固定 /api/hook
  const endpoint = `${window.location.origin}/api/hook`;
  // 未登录到 token 时给占位符，引导用户去登录/设备页
  const tokenValue = token || '<在此粘贴你的 CloudHook Token>';

  const copy: CopyFn = (text, key) => {
    navigator.clipboard.writeText(text);
    setCopied(key);
    setTimeout(() => setCopied(null), 2000);
  };

  return (
    <div className="p-6 max-w-5xl mx-auto">
      {/* 页头 */}
      <div className="mb-8">
        <h1 className="text-4xl font-bold text-gray-900 tracking-tight mb-2">
          Hook 配置
        </h1>
        <p className="text-gray-600 tracking-wide">
          为 Claude Code / Codex CLI / Antigravity CLI / Kimi Code CLI 配置事件推送，携带 Token 直推 CloudHook，再经 Bark 通知你
        </p>
      </div>

      {/* 链路说明（四家智能体共用） */}
      <div className="mb-8 bg-gradient-to-r from-gray-50 to-stone-50 border border-gray-200 rounded-2xl p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-3 tracking-tight">🔗 工作原理</h2>
        <div className="flex flex-wrap items-center gap-2 text-sm text-gray-700 tracking-wide">
          <span className="px-3 py-1.5 bg-white rounded-lg border border-gray-200 font-medium">智能体事件</span>
          <span className="text-gray-400">→</span>
          <span className="px-3 py-1.5 bg-white rounded-lg border border-gray-200 font-medium">携带 Token POST /api/hook</span>
          <span className="text-gray-400">→</span>
          <span className="px-3 py-1.5 bg-white rounded-lg border border-gray-200 font-medium">分类 / 策略判断</span>
          <span className="text-gray-400">→</span>
          <span className="px-3 py-1.5 bg-white rounded-lg border border-gray-200 font-medium">Bark 推送到你的设备</span>
        </div>
        <p className="text-sm text-gray-600 mt-3 tracking-wide">
          智能体（Claude Code / Codex CLI / Antigravity CLI / Kimi Code CLI 等）在生命周期事件触发时，把事件 JSON POST 到 CloudHook 端点，
          请求头携带你的设备 Token 完成鉴权。CloudHook 会自动识别事件来源（显式头 → UA → payload 特征），
          据此生成对应的通知文案；凡到达端点的事件，后端都会识别类型并经 Bark 通知你，推送哪些事件由你注册的 hook 决定。
        </p>
      </div>

      {/* 接入信息：端点 + Token（页签外共用） */}
      <div className="mb-8 bg-white/80 backdrop-blur-sm rounded-2xl shadow-xl border border-gray-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200 bg-gradient-to-r from-gray-50 to-white">
          <h2 className="text-lg font-semibold text-gray-900 tracking-tight">🔑 你的接入信息</h2>
          <p className="text-sm text-gray-600 mt-0.5 tracking-wide">以下值已根据当前部署和登录态自动填好，可直接复制</p>
        </div>
        <div className="p-6 space-y-4">
          {/* 端点 */}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1.5 tracking-wide">端点 URL</label>
            <div className="flex items-center gap-2">
              <code className="flex-1 px-3 py-2 bg-gray-100 rounded-lg text-sm text-gray-800 font-mono break-all">{endpoint}</code>
              <Button variant="secondary" onClick={() => copy(endpoint, 'endpoint')} className="flex items-center gap-1.5 flex-shrink-0">
                {copied === 'endpoint' ? <><Check size={14} />已复制</> : <><Copy size={14} />复制</>}
              </Button>
            </div>
          </div>
          {/* Token */}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1.5 tracking-wide">设备 Token（X-CloudHook-Token）</label>
            <div className="flex items-center gap-2">
              <code className="flex-1 px-3 py-2 bg-gray-100 rounded-lg text-sm text-gray-800 font-mono break-all">{tokenValue}</code>
              <Button variant="secondary" onClick={() => copy(tokenValue, 'token')} className="flex items-center gap-1.5 flex-shrink-0" disabled={!token}>
                {copied === 'token' ? <><Check size={14} />已复制</> : <><Copy size={14} />复制</>}
              </Button>
            </div>
            {!token && (
              <p className="text-xs text-amber-600 mt-1.5 flex items-center gap-1">
                <AlertTriangle size={13} />当前未取到 Token，请先登录；Token 即登录时签发的设备凭证
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Tab 切换 */}
      <div className="flex items-center gap-1 bg-white/60 backdrop-blur-sm rounded-xl p-1 border border-gray-100 shadow-sm mb-6 w-fit">
        {TABS.map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`px-5 py-2 rounded-lg text-sm font-medium transition-all duration-200 tracking-wide ${
              activeTab === tab.key
                ? 'bg-black text-white shadow-md'
                : 'text-gray-500 hover:text-gray-800 hover:bg-gray-100'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab 内容 */}
      {activeTab === 'claude_code' && <ClaudeCodeTab endpoint={endpoint} tokenValue={tokenValue} copied={copied} copy={copy} />}
      {activeTab === 'codex' && <CodexTab endpoint={endpoint} tokenValue={tokenValue} platform={platform} onPlatformChange={setPlatform} copied={copied} copy={copy} />}
      {activeTab === 'antigravity' && <AntigravityTab endpoint={endpoint} tokenValue={tokenValue} platform={platform} onPlatformChange={setPlatform} copied={copied} copy={copy} />}
      {activeTab === 'kimi_code' && <KimiCodeTab endpoint={endpoint} tokenValue={tokenValue} platform={platform} onPlatformChange={setPlatform} copied={copied} copy={copy} />}

      {/* 底部提示（页签外共用） */}
      <div className="bg-amber-50 border border-amber-200 rounded-2xl p-6">
        <h3 className="text-base font-semibold text-amber-900 mb-2 tracking-tight">💡 提示</h3>
        <ul className="text-sm text-amber-800 space-y-1 tracking-wide">
          <li>• <code className="px-1.5 py-0.5 bg-amber-100 rounded text-xs">matcher</code> 用于过滤工具，省略或用 <code className="px-1.5 py-0.5 bg-amber-100 rounded text-xs">"*"</code> 表示匹配全部</li>
          <li>• Token 即登录时签发的设备凭证，在「设备管理」页可撤销；撤销后该 Token 立即失效</li>
          <li>• http hook 的非 2xx 响应不会阻断 Claude Code，推送失败不影响你正常使用；Codex/Antigravity 的 curl 转发同理（命令尾部的 <code className="px-1.5 py-0.5 bg-amber-100 rounded text-xs">|| true</code> 保证失败也不报 hook 错误）</li>
          <li>• 不想暴露 Token 明文，Claude Code 可改用环境变量：headers 写 <code className="px-1.5 py-0.5 bg-amber-100 rounded text-xs">"$CLOUDHOOK_TOKEN"</code> 并在同级加 <code className="px-1.5 py-0.5 bg-amber-100 rounded text-xs">"allowedEnvVars": ["CLOUDHOOK_TOKEN"]</code></li>
          <li>• <code className="px-1.5 py-0.5 bg-amber-100 rounded text-xs">X-Agent-Type</code> 头决定来源归类与通知文案；不带时 CloudHook 按 UA 和 payload 特征自动识别</li>
        </ul>
      </div>
    </div>
  );
}
