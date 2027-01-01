# hcodex — code-agent harness cá nhân (fork của openai/codex)

Branch `my-harness` trong repo này. Binary tên `hcodex`, tách hoàn toàn khỏi
`codex` của Codex CLI / ChatGPT Desktop app (dùng song song được).

## Khác gì so với codex gốc

| Thay đổi | File |
|---|---|
| Binary `hcodex` (thay vì `codex`) | `codex-rs/cli/Cargo.toml` |
| Home mặc định `~/.hcodex` (vẫn tôn trọng `CODEX_HOME`) | `codex-rs/utils/home-dir/src/lib.rs` |
| Cổng kiểm tra `[verify_gate]` (28/12/2026): lượt có đổi file phải qua lệnh test của dự án trước khi kết thúc, rớt thì lỗi được đưa lại cho model, tối đa `max_rounds` lần. Tắt cho tới khi khai trong config | `codex-rs/core/src/session/hcodex_verify_gate.rs`, `codex-rs/config/src/types.rs` |
| Provider built-in `local-proxy` và là provider **mặc định** | `codex-rs/model-provider-info/src/lib.rs` |
| Model mặc định `claude-sonnet-5.5` khi dùng `local-proxy` (đổi từ `claude-sonnet-5` ngày 09/10/2026 vì Kiro bỏ model cũ) | `codex-rs/model-provider-info/src/lib.rs` (`LOCAL_PROXY_DEFAULT_MODEL`), `codex-rs/core/src/config/mod.rs` |
| Branding `OpenAI Codex` → `hcodex` | `codex-rs/tui/...`, `codex-rs/exec/...` |
| Check update + nút *Update now* trỏ về GitHub Release của fork (tag `hcodex-v*`), cập nhật bằng `install.sh` / `install.ps1` của release | `codex-rs/tui/src/updates.rs`, `update_action.rs`, `update_versions.rs`, `codex-rs/cli/src/doctor/updates.rs` |
| `/model` liệt kê model từ provider (`GET {base_url}/models`, mọi provider OpenAI-compatible) + effort low/medium/high/xhigh | `codex-rs/model-provider/src/local_proxy_models.rs`, `codex-rs/models-manager/src/manager.rs` |
| Catalog của proxy được chuẩn hoá thành prompt harness trung lập cho mọi model (GPT, Claude, Gemini, Qwen, GLM…), kể cả catalog file và prompt mặc định "running in the Codex CLI… led by OpenAI" (20/11/2026); cache model gắn identity provider+auth (cơ chế upstream) và không trộn catalog OpenAI bundled vào | `codex-rs/model-provider/src/local_proxy_models.rs`, `codex-rs/model-provider/src/provider.rs`, `codex-rs/models-manager/src/manager.rs` |
| `/provider` trong TUI: thêm provider (id, base URL, key) → kiểm tra `/models` → chọn model → ghi config + profile; `/model` gộp model của mọi provider, chọn là đổi provider **giữ nguyên hội thoại** (fork thread); `/provider use <id> [model]` là đường tắt | `codex-rs/tui/src/bottom_pane/provider_setup_view.rs`, `codex-rs/tui/src/chatwidget/provider_setup.rs`, `codex-rs/tui/src/app/provider_setup.rs` |
| Tin bị bộ lọc nội dung của provider chặn chỉ làm hỏng lượt đó, không làm chết phiên (17/12/2026). Mỗi request gửi lại cả lịch sử, nên trước đây một tin bị chặn làm mọi lượt sau (kể cả "hi") hỏng theo, và Kiro thường chỉ báo `Kiro stream ended without any content`. Giờ: thử lại 1 lần để model đưa hướng khác; vẫn bị chặn thì báo rõ, đánh dấu lượt đó trong lịch sử và bỏ nội dung của nó khỏi mọi prompt và bản compact (màn hình và file phiên vẫn giữ). Tin từng bị chặn ở lượt trước cũng bị bỏ, việc của lượt đang làm được giữ. `/compact` (và compact tự động) bị chặn vì một tin như vậy thì tự bỏ tin đó rồi compact lại. Lỗi `cyber_policy` / `bio_policy` của model GPT cũng vậy: lượt dừng ngay, không thử lại, thông báo gốc giữ nguyên và có thêm một cảnh báo rằng tin đó đã bị bỏ khỏi context. Fusebox trước đây coi hai mã này trong stream là lỗi 500: gửi lại đúng tin đó sang tài khoản khác rồi làm rơi mã; giờ trả nguyên lỗi về (mới sửa trong `proxies/fusebox/` 0.17.3; proxy đang chạy build từ `~/github/Fusebox` 0.19.1, cùng bản sửa ở nhánh `policy-refusal-code` bên đó; đừng cài đè bằng bản 0.17.3 này). Không viết lại hay gửi lại yêu cầu bị chặn. Provider của OpenAI giữ semantics upstream | `codex-rs/core/src/hcodex_blocked_turn.rs`; móc trong `core/src/responses_retry.rs`, `core/src/session/turn.rs`, `core/src/context_manager/history.rs`, `core/src/compact.rs`; proxy `proxies/fusebox/src/formats/responses.rs`; test `hcodex_blocked_turn_hcodex_tests.rs`, `core/tests/suite/hcodex_blocked_turn.rs` |
| Ô lọc của các bảng chọn có ô lọc (`/model`, `/provider`…) giữ con trỏ terminal ở cuối chữ đã gõ (14/12/2026). Trước đó bảng không đặt con trỏ, nên bộ gõ tiếng Việt (VNI/Telex giữ từ đang gõ rồi nhờ terminal vẽ tại con trỏ) hiện chữ ở cuối danh sách, ô lọc vẫn trống. Danh sách vẫn chỉ lọc khi bộ gõ nhả chữ (dấu cách hoặc phím không phải chữ); muốn lọc theo từng phím thì chuyển sang bàn phím ABC | 2 móc trong `codex-rs/tui/src/bottom_pane/list_selection_view.rs` (`cursor_pos` và nhánh vẽ ô lọc); test `search_cursor_hcodex_tests.rs` |
| ~~Thread chạy tiếp trên provider nó đã ghi khi profile/`/model` chọn provider khác~~: từ sync 19/11/2026 upstream tự làm việc này (`e115d5f90d`), bản vá hcodex đã gỡ. Cờ `[features] thread_keeps_provider` còn lại như cờ rỗng để config cũ không báo lỗi | `codex-rs/features/src/lib.rs` (cờ rỗng), test canh `thread_on_other_configured_provider_stays_writable` trong `codex-rs/app-server/src/config_manager_provider_tests.rs` |
| HTTP 429 từ provider **không phải OpenAI** được retry ở lớp HTTP, tôn trọng `Retry-After` (codex gốc không retry 429) | `codex-rs/model-provider-info/src/lib.rs` (`retry_429`), `codex-rs/codex-client/src/retry.rs` (1 dòng gọi) + `retry/hcodex_rate_limit.rs` |
| `server_is_overloaded` và rate-limit báo **trong stream** được retry cấp turn (2s→30s/lần, tối đa `stream_max_retries`) thay vì kết thúc turn giả. HTTP 429 `usage_limit_reached` của proxy chỉ được retry ở lớp HTTP (`request_max_retries`), hết lượt là turn dừng với lỗi. OpenAI chính chủ giữ semantics upstream | `codex-rs/core/src/session/turn.rs`, `codex-rs/core/src/responses_retry.rs` (+ test `core/tests/suite/hcodex_overload_retry.rs`) |
| Tool kiểu `namespace` (multi-agent v2 `collaboration`, MCP `mcp__<server>`) được **trải phẳng** thành function `<namespace>__<tool>` cho provider không phải OpenAI (proxy/gateway bỏ qua tool type lạ → model mất tool); call trả về được map lại đúng handler | `codex-rs/core/src/tools/flat_namespaces.rs`, `codex-rs/core/src/tools/router.rs`, `codex-rs/model-provider-info/src/capabilities.rs` (`responses_extensions`) |
| Item `agent_message` (task gửi cho subagent, final answer gửi về cha) được render thành message `user` thuần cho provider không phải OpenAI (proxy bỏ item lạ → subagent không nhận task) | `codex-rs/core/src/client_common.rs` (`render_agent_messages_as_plain_text`), `codex-rs/core/src/client.rs` |

Phần lớn code của harness nằm trong file riêng (`hcodex_*.rs`, `*_hcodex_tests.rs`), file upstream chỉ có
dòng gọi, nên rebase vẫn dễ. Xem mình đã đụng những gì: `git diff --stat main...my-harness -- codex-rs`.
Sau sync 07/10/2026 nhiều hook harness đã được thay bằng cơ chế upstream: cache catalog
theo identity provider+auth, `with_provider_catalog()` (không trộn catalog OpenAI),
`Retry-After` native ở lớp HTTP, `[model_providers.x.capabilities]` của upstream
(`external_web_access`, `remote_compaction`; hcodex thêm `responses_extensions`) — cấp
provider, bổ sung chứ không trùng `model_overrides.toml` (cấp model).

Lưu ý: codex chỉ hỗ trợ **OpenAI Responses API** (`wire_api = "chat"` đã bị
xoá). Provider nào chỉ có `/chat/completions` (Anthropic, Gemini, Groq…) phải đi
qua gateway nói được `/v1/responses` (proxy local ở dưới, LiteLLM, OpenRouter…).

## Nguyên tắc: một harness riêng, lõi vẫn theo upstream (chốt 19/11/2026)

Mục tiêu của repo này: **một** harness cá nhân gồm CLI, app desktop, plugin, proxy, không tách
nhiều repo để khỏi phải bảo trì. Ràng buộc đi kèm: lõi harness (`codex-rs/`) tiếp tục nhận cập
nhật từ openai/codex, vì một người không phát triển nổi toàn bộ lõi; ý tưởng riêng được thêm
vào miễn là **không làm lần sync sau conflict ở phần lõi**.

Vì vậy mỗi ý tưởng mới đặt ở chỗ ít đụng upstream nhất, theo thứ tự:

1. **Ngoài repo, trong `~/.hcodex`**: skill, role agent, profile, hook, plugin. Không bao giờ conflict.
2. **Thư mục hoặc file mới mà upstream không có**: `hcodex-app/`, `docs/hcodex-skills/`,
   `scripts/…`, file Rust mới (`local_proxy_models.rs`, `flat_namespaces.rs`, `provider_setup*.rs`).
   Rebase không conflict vì upstream không sửa các đường dẫn này.
3. **Sửa file của upstream**: chỉ khi hai cách trên không làm được. Giữ móc thật nhỏ (vài dòng gọi
   sang file mới), đặt sau cờ `[features]` mặc định tắt, có test nằm trong gate của
   `sync-upstream.sh`, và ghi một dòng vào bảng "Khác gì so với codex gốc".

Trước khi vá lõi, xem upstream đã hoặc sắp có chưa. Hai ví dụ từ lần sync 19/11: bản vá
`thread_keeps_provider` bị upstream thay thế sau hai tuần, và `/provider` giờ trùng một phần
với màn quản lý provider của upstream.

Số đo lần sync 19/11 (880 commit upstream): 75 commit harness, chỉ 12 commit đụng file bị
conflict, 16 file conflict; `hcodex-app/` và `docs/hcodex-skills/` không gây conflict nào.

### Diện tích vá lõi và cách giữ nó nhỏ (rà 19/11/2026)

Đo bằng `git diff --numstat --diff-filter=M main my-harness`: harness sửa **76 file của
upstream** (khoảng 1.940 dòng thêm, 88 dòng bớt) và thêm 370 file riêng. 26 trong 76 file là vá
TUI (khối sub-agent, `/subagents`, bộ chọn `/model`); khi app desktop thay được các màn đó thì
nhóm này bỏ được.

Conflict tăng theo khoảng cách sync, không theo số file vá: 880 commit upstream → 16 file
conflict; 72 commit → 1 file. 16 file lần 19/11 chia theo tính năng: chọn model/provider 6, hai
cờ `plugin_marketplace_auto_upgrade` + `agent_role_provider` 4, bảng `/subagents` 2, đổi tên +
`ProviderCredential` 2, `thread_keeps_provider` 2 (đã bỏ).

Quy ước áp dụng từ 19/11/2026 cho mọi bản vá lõi:

- **Test của hcodex không viết nối vào file test của upstream.** Đặt trong file riêng
  `<tên>_hcodex_tests.rs` cạnh file nguồn, móc bằng 3 dòng ngay sau `mod tests;` của upstream:
  `#[cfg(test)] #[path = "<tên>_hcodex_tests.rs"] mod hcodex_tests;`. Gate lọc theo
  `hcodex_tests`. Hàm phụ trợ private của file test upstream thì chép lại bản nhỏ vào file
  riêng. Đã chuyển: `models-manager/src/manager`, `core/src/agent/role`,
  `app-server/src/config_manager`, `core/src/client_common`, `model-provider/src/provider`,
  `core/src/config` (`config_hcodex_tests.rs`), `core/src/responses_retry`. Chưa chuyển vì dựa
  nặng vào helper của upstream và nằm giữa file: 2 test trong `core/src/tools/spec_plan_tests.rs`,
  1 test trong `core/tests/suite/model_switching.rs`.
- **Khối code lớn không nằm nhờ trong file upstream.** Tách ra module con, file upstream chỉ
  giữ dòng `mod` và dòng gọi: `models-manager/src/config/model_overrides.rs` (trước là 371
  dòng trong `config.rs` vốn 12 dòng), `codex-client/src/retry/hcodex_rate_limit.rs`.
- **File sinh tự động không trộn tay**: `core/config.schema.json`, `Cargo.lock`, `*.snap`. Khi
  rebase conflict ở các file này, `sync-upstream.sh` lấy bản upstream, ghi tên file vào
  `.git/hcodex-regen`, rồi sinh lại trước gate (`codex-write-config-schema`, test TUI với
  `INSTA_UPDATE=always`, `cargo metadata`) và commit "Regenerate generated files after sync".
- **Lịch sử nhánh gọn**: mỗi vùng lõi chỉ do một commit đụng tới, nếu không rebase sẽ conflict
  lại ở từng commit cũ. Ngày 19/11 gộp 77 commit harness thành 1 commit squash (lịch sử cũ ở tag
  `harness-pre-squash-20261119T145649Z`); lịch sử `hcodex-app/` giữ nguyên vì không đụng lõi.

`codex-client` của upstream có `test = false` trong `[lib]`, nên tới 26/12/2026 các test trong
`retry/hcodex_rate_limit.rs` chưa bao giờ chạy trong CI hay gate dù nhóm vẫn xanh. Dòng đó đã bỏ;
`SC13` đỏ nếu một crate trong `harness-unit-groups.txt` lại bị bỏ qua kiểu này.

## App desktop: `hcodex-app/` (gộp vào repo 19/11/2026)

Trước đây là repo riêng `~/github/codex-ide` (không có remote). Gộp vào đây bằng
`git format-patch --root` bên đó rồi `git am --directory=hcodex-app
--exclude='hcodex-app/src/protocol/*'` bên này: 6 commit giữ nguyên tác giả và ngày, 7 commit chỉ
sinh lại kiểu giao thức bị bỏ. Đổi tên từ `codex-ide` thành `hcodex` (binary `hcodex-app`,
bundle `com.hiepln.hcodex-app`).

App **không link mã của lõi**: vỏ Tauri gọi `hcodex app-server` làm tiến trình con và nói
JSON-RPC. Thứ duy nhất lấy từ lõi là bộ kiểu TypeScript trong `hcodex-app/src/protocol/`, giờ
**không commit** mà do `scripts/gen-protocol.mjs` sinh từ binary hcodex đang cài ở đầu
`pnpm dev` / `pnpm build` (chỉ sinh lại khi binary đổi). Sau mỗi lần sync,
`sync-upstream.sh` tự chạy `pnpm build` ở đây: vừa sinh lại kiểu vừa để `tsc` báo chỗ giao thức đổi.

```bash
cd hcodex-app && pnpm install
pnpm tauri dev        # chạy app; pnpm tauri build để đóng gói
```

Có gì (đợt 1, 19/11):

| Phần | Dùng lệnh app-server nào |
|---|---|
| Tab Sessions: phiên gom theo project, tìm kiếm, mở lại đúng provider/model | `thread/list` (phải gửi `modelProviders: []`, không thì chỉ ra phiên của provider mặc định), `thread/resume` |
| Ô chọn model gộp mọi provider; đổi provider giữa chừng thì fork thread | `modelProvider/list`, `model/list { modelProvider }`, `thread/fork` |
| Cây Agents: Main + subagent, trạng thái, model, thời gian, lệnh đang chạy, đếm running/done | item `subAgentActivity` của thread cha, `thread/status/changed`, `turn/*`, `thread/read` |
| Bấm subagent để xem luồng của nó (chỉ xem) | event `item/*` gắn `threadId` của subagent |

Điều rút ra khi làm: subagent (multi_agent_v2) **không** có `thread/started`; nó xuất hiện qua
`subAgentActivity` trong thread cha và qua event mang `threadId` lạ. `modelProvider/list` của
upstream không liệt kê `local-proxy` và báo mặc định là `openai`; app đi vòng bằng `model/list`
không kèm provider, chưa sửa trong lõi.

Phát triển giao diện không cần vỏ desktop (app-server từ chối WebSocket có header `Origin`, nên
đi qua proxy dev chỉ nhận đúng origin của trang dev):

```bash
hcodex app-server --listen ws://127.0.0.1:4599
cd hcodex-app && HCODEX_APP_WS=ws://127.0.0.1:4599 pnpm dev   # mở http://localhost:1420/?cwd=<thư mục>
```

**Đợt 2 (20/11/2026): bố cục ba cột, chế độ Chat và Code.** Chốt với user: cách chia Chat/Code
của Claude, khung bên trong của DeepSeek Harness, dòng hoạt động gọn kiểu Codex.

| Phần | Cách làm |
|---|---|
| Nút Chat/Code đầu sidebar; mỗi chế độ giữ phiên đang mở riêng | Chat = thread chạy ở `~/.hcodex/chat` (`initialize.codexHome` + `fs/createDirectory`), `sandbox: "read-only"`, `approvalPolicy: "never"`, kèm `developerInstructions`; Code = `workspace-write` + `on-request` như trước. Mở lại hoặc fork phiên nào cũng gửi lại quyền của chế độ đó (Code: `workspace-write`, Chat: chỉ đọc), vì app-server không tự giữ sandbox đã ghi (sửa 20/11, xem "Bộ test của harness") |
| Sidebar: New session, Plugins, Skills, MCP servers, Providers, rồi Workspaces (Code) hoặc History theo ngày (Chat) | `thread/list` với `cwd: <thư mục chat>` cho Chat; Code lọc bỏ thư mục chat ở client |
| Cột giữa: mỗi việc agent làm là một dòng (Thought, lệnh, file sửa `+N -M`, sub-agent, tool), bấm để xem chi tiết; ô nhập có chọn model và % context | `thread/tokenUsage/updated` (`last.totalTokens / modelContextWindow`) |
| Cột phải: Changes, Files (cây + editor), Terminal, dưới cùng là Agents | Changes = `git diff HEAD` + file untracked qua `command/exec` (`src/lib/git.ts`), đọc lại khi xong lượt và khi `fs/changed`; không phải repo git thì dùng `turn/diff/updated` |
| Bốn trang chỉ đọc thay chỗ khung chat | `plugin/list`, `skills/list`, `mcpServerStatus/list`, `modelProvider/list` + catalog của ô chọn model |

Kiểm tra trên app-server thật qua browser pane (model `claude-haiku-5-5` trên `hibox`): Chat trả
lời và được ghi `read-only`/`never`; Code tạo và sửa file trong workspace tạm, Changes hiện đúng 2
file, Files mở được file, Terminal chạy lệnh; 2 sub-agent chạy song song hiện dải "2 subagents
running", danh sách Agents và xem được từng agent.

Điều rút ra đợt 2:

- `[agents] default_subagent_model` (đang là `claude-sonnet-5.5`, tên của `local-proxy`) không tồn
  tại trên provider khác, nên phiên đổi sang `hibox` gọi `spawn_agent` là lỗi `Unknown model`. App
  truyền `config: { "agents.default_subagent_model": <model của phiên> }` khi `thread/start` và
  `thread/fork` trên provider khác provider mặc định. CLI vẫn cần profile như cũ.
- Tên class CSS của khung ngoài không được trùng tên chế độ (`chat`): `.chat` là class của cột
  chat, gắn nhầm lên `.layout` làm vỡ lưới.
- Chưa có: render markdown cho câu trả lời, nút "Tiếp tục trong Code" từ Chat, lọc plugin theo
  loại cho Chat, bật/tắt plugin và sửa provider ngay trong app (các trang hiện chỉ đọc).

**Đợt 3 (20/11/2026): hoàn thiện giao diện.** User chê bản đợt 2 "thô" so với DeepSeek Harness.
So hai bên cạnh nhau thì khung ba cột đã đúng, cái kém là lớp hoàn thiện. Đã làm, tất cả trong
`hcodex-app/src/`, không thêm thư viện:

| Phần | Thay đổi |
|---|---|
| Nền tảng (`app.css`) | Màu theo biến, **sáng/tối theo hệ thống** (`prefers-color-scheme` + `color-scheme`); sidebar sáng hơn cột chat, viền mảnh; chữ 13.5–14.5px, dòng 30–32px; thanh cuộn mảnh (trước là thanh trắng mặc định); một màu nhấn xanh |
| Sidebar | Logo, nút New session dạng viên, icon cho từng mục; workspace là thư mục có mũi tên gập, phiên thụt vào; thời gian chỉ hiện khi rê chuột; ô tìm và ô thêm thư mục ẩn sau icon; phiên chưa có tên hiện "Untitled" mờ thay cho "(untitled)" |
| Chat | Tin của user là bong bóng bên phải; câu trả lời **render Markdown** (`Markdown.tsx` tự viết: heading, danh sách lồng, bảng, quote, code block có nút copy, link mở ngoài app; dựng node React trực tiếp nên không chèn được HTML); dòng Thought/lệnh có mũi tên gập; file agent sửa hiện thành thẻ; ba chấm "Working" khi agent đang bận mà chưa có chữ; nút copy câu trả lời khi rê chuột |
| Ô nhập | Thẻ bo tròn có viền sáng khi focus; nút gửi tròn màu nhấn; **ô chọn model tự vẽ** (`ModelPicker.tsx`: gõ để lọc theo model hoặc provider, ↑↓ Enter, nhóm theo provider, "Custom model…"); dòng trạng thái bên dưới: chế độ quyền, số token, thanh % context |
| Cột phải | Tab có icon và gạch chân màu nhấn; cây file có icon thư mục/file tô màu theo đuôi; tab editor có icon, chấm chưa lưu, thanh đường dẫn; **Changes là từng khung theo file** (`DiffView.tsx`: tên file, `+N -M`, dòng thêm/xoá tô nền, gập được, nút mở file) thay cho chữ diff thô trong Monaco; Monaco và terminal dùng cùng màu nền với app ở cả hai giao diện (`lib/theme.ts`) |

Kiểm trên app-server thật qua browser pane (dark và light, `claude-haiku-5-5` trên `hibox`): Chat
trả về mẫu Markdown đủ loại và render đúng; Code tạo file, chạy lệnh, sửa README, Changes hiện 3
khung file, Files mở được file; trang Providers và Skills. `pnpm build` và `harness-test.sh -k SC`
qua. Chưa nhìn tận mắt: cửa sổ Tauri thật, dải sub-agent và thẻ xin duyệt với màu mới (chỉ đổi CSS).

Chưa làm trong đợt 3: thanh tiêu đề liền cửa sổ kiểu macOS (`titleBarStyle: Overlay`, cần quyền
kéo cửa sổ và phải thử trên cửa sổ thật), tab Trajectory, tô màu cú pháp trong code block của
câu trả lời, gộp nhiều dòng Thought/lệnh liên tiếp thành một dòng tóm tắt.

**Đợt 4 (21/11/2026): cột phải làm lại theo kiểu "một dải tab + nút `+`".** User chưa ưng cột
phải của đợt 3 (tab Files chia đôi một cột hẹp cho cây file và editor, hai tầng tab chồng nhau)
và gửi ảnh cột phải của Claude desktop làm mẫu: nút `+` xổ danh sách pane, mở được nhiều terminal,
có Browser. Đã làm:

| Phần | Cách chạy |
|---|---|
| Dải tab (`RightPane.tsx`, `lib/panes.ts`) | Một dải duy nhất cho mọi thứ đang mở: Changes, Files, các terminal, các trang web, **và mỗi file đang mở là một tab**. Tab nào cũng đóng được (nút ×, hoặc bấm chuột giữa). Nhiều tab thì dải cuộn ngang, tab đang xem tự cuộn vào tầm nhìn |
| Nút `+` | Xổ danh sách Changes (kèm `+N −M`) / Browser / Files / Terminal với phím tắt. Changes và Files chỉ có một tab (bấm lại là nhảy về tab đó); **mỗi lần chọn Terminal hoặc Browser là một tab mới** ("Terminal 2", …). Đóng hết tab thì cả cột hiện chính danh sách này ở giữa |
| Phím tắt (`App.tsx`) | ⇧⌘D Changes, ⇧⌘B Browser, ⇧⌘F Files, ⌘J Terminal. Phím tắt dùng lại terminal/trang đang có, không mở thêm. Chỉ bắt ⌘, không bắt Ctrl (Ctrl+J, Ctrl+D là của shell) |
| Files (`FileTree.tsx`) | Chỉ còn cây thư mục, trọn chiều rộng. Ô **Search files** tìm theo bất kỳ phần nào của đường dẫn (danh sách lấy bằng `git ls-files -co --exclude-standard`, không phải repo thì `find`), ↑↓ Enter. File chưa commit có chữ `A`/`M` và tên tô màu, thư mục chứa thay đổi có chấm |
| File (`Editor.tsx`) | Mở file từ cây, từ ô tìm, từ thẻ file trong chat hay từ Changes đều thành tab riêng, editor được trọn cột. Thanh đường dẫn có trạng thái "Unsaved · ⌘S" và nút copy đường dẫn |
| Browser (`Browser.tsx`, `lib/browser.ts`) | Ô địa chỉ + iframe. Gõ `3000` mở `http://localhost:3000`, host local dùng `http://`, còn lại `https://`. Trang chạy trong iframe `sandbox` **không có** `allow-top-navigation`, nên không đẩy được app sang trang khác. Site cấm nhúng (`X-Frame-Options`, `frame-ancestors`; GitHub, Google…) không hiện được trong iframe: app đọc header bằng `curl -sIL` qua `command/exec` rồi báo thẳng kèm nút mở bằng trình duyệt hệ thống, thay vì để khung trắng |
| Terminal (`Terminal.tsx`) | Mỗi tab một shell riêng; shell khởi động lần đầu tab được xem và sống tiếp khi tab khác ở trước; đóng tab là kill shell. Tab vừa đưa lên trước thì nhận bàn phím luôn (trừ tab được khôi phục lúc mở app, để không cướp focus của ô chat) |
| Nhớ bố cục | Danh sách tab (trừ tab file) và tab đang xem lưu ở `localStorage` khoá `hcodex.panes`. Mặc định: Changes, Files, Terminal |

Sửa kèm, đều là lỗi có sẵn lộ ra khi làm:

- **Diff sai khi workspace là thư mục con của repo** (ví dụ mở `codex/hcodex-app`): `git diff HEAD`
  in đường dẫn tính từ gốc repo và gồm cả thay đổi ngoài workspace, nên nút mở file trỏ sai chỗ.
  `lib/git.ts` giờ dùng `--relative`.
- **Viền đen quanh terminal**: khung bọc dùng class `.terminal`, trùng class mà xterm tự gắn lên
  phần tử của nó, nên padding bị áp hai lần và lộ nền đen mặc định của xterm. Đổi thành
  `.term-view`/`.term-mount`; padding nằm ở lớp ngoài vì add-on fit đo hộp của phần tử cha, để
  padding ngay trên đó thì dòng cuối bị cắt.
- `fs/watch` trên workspace trước do cây file giữ, nên khi không mở tab Files thì Changes và file
  đang mở không tự cập nhật. Giờ `RightPane` giữ watch suốt phiên Code.
- Diff của turn không còn giật tab Changes lên khi user đang ở terminal hoặc Browser.

Kiểm qua browser pane trên app-server thật (dark và light): menu `+`, mở Terminal 2 và gõ lệnh ở
cả hai shell, ⌘J, Browser với một trang `localhost` (link `target=_top` trong trang bị sandbox
chặn), `github.com` ra thông báo cấm nhúng, tìm file → Enter → tab file, Changes, đóng hết tab ra
danh sách ở giữa, tải lại trang giữ nguyên bố cục. `pnpm build` và `harness-test.sh -k SC` qua.
Chưa kiểm: cửa sổ Tauri thật (iframe `http://localhost` từ app đóng gói `tauri://`, các phím tắt
trong WKWebView); trang ngoài như `example.com` không tải được trong browser pane của Claude nên
đường "site cho nhúng" mới thử với localhost.

Giới hạn đã biết của Browser: không có Back/Forward và ô địa chỉ không theo link bấm trong trang
(iframe khác origin không cho đọc). Muốn trình duyệt thật (mở được GitHub, có lịch sử) phải dùng
webview con của Tauri (feature `unstable`), chưa làm.

Chưa làm: gói proxy vào app, đóng gói trong workflow `hcodex-release`.

## Proxy trong repo: `proxies/fusebox/` (gộp vào 21/11/2026)

Fusebox là proxy local đứng sau provider `hibox` (`http://127.0.0.1:8317/v1`): một cổng
OpenAI/Claude/Gemini-compatible trên các tài khoản cá nhân, viết bằng Rust, giấy phép MIT. Trước
đây nó là repo riêng `~/github/Fusebox` (fork của `DigitalPals/Fusebox`, nhánh `kiro`, 23 commit
riêng, chủ yếu là provider Kiro). Giờ source nằm trong repo này, đúng nguyên tắc "một harness gồm
CLI, app desktop, plugin, proxy".

Kiro-Go (`~/github/Kiro-Go`, cổng 8181, provider `local-proxy`) **không** gộp: Fusebox đã có
provider Kiro, user chốt 21/11 là không cần.

Cách gộp: hai commit thường, không dùng `git subtree` (subtree tạo commit có file nằm ở gốc repo
cộng một merge, mà `sync-upstream.sh` rebase `my-harness` nên sẽ làm vỡ):

1. `proxies/fusebox: import Fusebox v0.17.3`: cây nguyên bản của upstream ở tag `v0.17.3`.
2. `proxies/fusebox: hcodex changes on top of v0.17.3`: cây của nhánh `kiro` (`6501c4b`,
   bản `0.17.3-hibox.1`, đúng source của binary đang chạy). Diff của commit này chính là phần
   sửa riêng: 55 file, +7369 −132.

Kiểm khi gộp: cây `proxies/fusebox` trùng byte với nhánh `kiro` của fork; nhánh đó đã public sẵn
trên `hiepnhoc/FuseBox`; rà 23 commit riêng không có chuỗi dạng key, token hay email thật;
`config.yaml` và `usage.sqlite3` vốn bị `.gitignore` nên không đi theo. Config, tài khoản và
usage vẫn ở `~/.fusebox/`, không bao giờ vào git (test `SC-10` canh điều này).

`proxies/fusebox.upstream` ghi bản upstream mà cây đang dựa trên (`url`, `ref`, `commit`).
Tag `v*` của Fusebox được fetch vào `refs/fusebox/tags/*`, không lẫn vào tag của repo này.

Mọi thao tác qua một script:

```bash
scripts/fusebox.sh status         # job launchd, bản đang cài / bản source, số model đang phục vụ
scripts/fusebox.sh build          # cargo build --release trong proxies/fusebox (toolchain riêng 1.100.0)
scripts/fusebox.sh install        # build, backup binary đang cài, thay, restart job, kiểm /v1/models; không lên thì tự trả bản cũ
scripts/fusebox.sh rollback       # trả lại binary đã backup (~/.hcodex/backup/fusebox)
scripts/fusebox.sh sync --check   # upstream có bản mới hơn bản đang dựa không
scripts/fusebox.sh sync [tag]     # áp thay đổi của upstream từ bản đang dựa tới tag đó (3-way), để ở trạng thái staged
```

- Binary cài vẫn ở `~/.local/bin/fusebox` và job launchd vẫn là `com.fusebox.proxy`: gộp source
  không đổi cách proxy chạy. `build.rs` của Fusebox đọc commit từ `.git` của chính thư mục nó, mà
  thư mục con thì không có, nên script truyền `FUSEBOX_COMMIT` là commit cuối đụng tới proxy.
- `sync` đã thử trên worktree tạm: đặt cây về `v0.17.2`, sync lên `v0.17.3`, kết quả trùng byte
  với cây `v0.17.3` thật. Trường hợp có conflict với phần sửa riêng thì script dừng với mã 2 và
  liệt kê file; chưa có dịp thử thật vì upstream chưa ra bản sau `v0.17.3`.
- Build Fusebox **không** nằm trong `sync-upstream.sh`: hai upstream khác nhau, hỏng bên này
  không nên chặn bên kia.

**Trang Proxies trong app (`hcodex-app`, 21/11/2026).** Mục Proxies ở sidebar, mỗi proxy một
thẻ: trạng thái job launchd (đang chạy / dừng / chưa cài, pid, chạy từ lúc nào), địa chỉ, provider
và số model nó đang liệt kê, bản đang cài, nút Restart (bấm hai lần để xác nhận), tóm tắt 200
dòng log cuối (số lỗi, cảnh báo, dòng rate-limit, cảnh báo gần nhất) và đuôi log tự làm mới 8
giây. Tên tài khoản trong log bị che còn hai chữ đầu, bật lại bằng ô "Show account names".

- Proxy vẫn do launchd nuôi, app chỉ là bảng điều khiển: tắt app thì `hcodex` trong terminal
  vẫn có provider.
- Danh sách proxy: Fusebox có sẵn trong code (`src/lib/proxies.ts`, vì nó nằm trong repo);
  `~/.hcodex/proxies.json` (mảng cùng cấu trúc) thay danh sách đó khi có.
- App không đọc key: trạng thái "đang phục vụ" lấy từ `model/list { modelProvider }` của
  app-server. Trạng thái job và log đọc bằng `command/exec` với `sandboxPolicy:
  dangerFullAccess`, vì trong sandbox mặc định `launchctl list` trả rỗng và `ps` bị chặn; giá
  trị từ khai báo proxy được truyền làm tham số vị trí, không ghép vào chuỗi lệnh.
- Kiểm qua browser pane trên proxy thật: thẻ hiện đúng (59 model, bản `0.17.3-hibox.1`); bấm
  Restart khi proxy đang rảnh thì job đổi pid, log ghi "shutting down; finishing requests in
  flight" rồi lên lại, vài giây sau đủ 59 model. Ngay sau restart số model hiện thấp hơn (41)
  cho tới khi các tài khoản nạp xong.

**Tab Accounts và Settings của Fusebox, viết bằng giao diện của app (23/11/2026).** Thẻ của proxy
nào khai `admin: "fusebox"` (Fusebox có sẵn; trong `~/.hcodex/proxies.json` thì thêm trường đó) có
ba tab: Status (phần cũ), Accounts, Settings.

| Tab | Có gì |
|---|---|
| Accounts | Tài khoản gom theo provider: trạng thái (Ready / Cooling / Quota used up / Out of credit / Error / Sign-in expired / Disabled, kèm thời gian còn lại), hai thanh mức dùng ngay trên dòng, số model. Bấm vào dòng: đủ mọi giới hạn và giờ reset, số request, lần dùng cuối, hạn đăng nhập, priority, và các nút Disable/Enable, Refresh sign-in, Refresh usage, Test, Clear the error, Remove (bấm hai lần). Tự làm mới 15 giây |
| Settings | 14 thiết lập dạng công tắc / số / lựa chọn, chia nhóm Routing, Requests, Providers, Logging. Save ghi thẳng vào file config của proxy và proxy áp dụng ngay; ô đổi có vạch xanh bên trái, số ngoài khoảng thì không cho lưu |

- **Gọi API thế nào:** `/api/*` của Fusebox không trả header CORS nên trang của app không
  `fetch` thẳng được. Mọi lệnh đi qua `command/exec` chạy `curl --noproxy '*'` trên máy
  app-server (`src/lib/fusebox.ts`), giá trị truyền bằng tham số vị trí như các lệnh proxy khác.
  Nhờ vậy chạy được cả trong cửa sổ Tauri lẫn bản xem trên trình duyệt.
- **Key:** proxy của máy này không đặt `management-key` nên gọi từ máy là được. Nếu sau này đặt,
  API trả 401 và hai tab chỉ hiện thông báo kèm nút mở dashboard của Fusebox; app không đọc và
  không giữ mã đó. Câu trả lời của `/api/accounts` và `/api/config/settings` được lọc ngay trong
  `fusebox.ts`, chỉ giữ trường trang hiển thị, nên các danh sách key trong config không vào state.
- **Tên tài khoản** rút còn hai chữ đầu như trong log; ô "Show account names" bật cho cả ba tab.
- **Lưu config có chống ghi đè:** mỗi lần lưu gửi kèm `revision` của file lúc mở. File bị sửa
  từ ngoài thì Fusebox trả 409, trang báo và có nút Reload.
- **Chưa viết lại, vẫn làm ở dashboard của Fusebox** (nút "Connect an account" / "More in the
  dashboard" mở nó ở trình duyệt hệ thống): đăng nhập tài khoản mới, thêm API key, client key,
  TLS, webhook, usage, "Try a model", banked resets, window starter.

Kiểm 23/11 trên trình duyệt (browser pane). Proxy thật chỉ đọc: 9 tài khoản hiện đúng trạng thái
và mức dùng, Settings nạp đúng giá trị; sau buổi kiểm `revision` của config không đổi và không
tài khoản nào bị tắt. Các nút ghi thử trên một Fusebox dựng tạm ở cổng 8399 (config và thư mục
tài khoản riêng, ba key giả): Disable/Enable, priority (ghi `priority: 5` vào config), Test
(provider không chạy nên ra đường lỗi, tài khoản chuyển Error), Clear the error, Remove (key biến
khỏi config), Save ba thiết lập (config đổi đúng), số ngoài khoảng bị chặn, sửa file từ ngoài rồi
Save ra 409 + Reload. `pnpm build` qua, `harness-test.sh -k SC` 12/12. **Chưa** kiểm trong cửa sổ
Tauri thật, chưa thử Refresh sign-in / Refresh usage / Test trên tài khoản thật (đụng provider
thật), và chưa thử đường 401 với một proxy có đặt `management-key`.

Chạy bản xem trên trình duyệt khi `pnpm tauri dev` đang giữ cổng 1420: dev server giờ chấp nhận
trang của chính cổng nó chạy (`vite.config.ts`, trước đây chỉ cổng 1420), nên mở bản thứ hai được:
`HCODEX_APP_WS=ws://127.0.0.1:4599 pnpm exec vite --port 1421 --strictPort` (cấu hình
`hcodex-app-check` trong `.claude/launch.json`).

Từ repo cũ `~/github/Fusebox`: 4 file UI đang sửa dở (`ui/app.js`, `ui/playground.js`,
`ui/i18n-zh.js`, `tests/ui-playground.test.cjs`: ô Model của "Try a model" thành danh sách chọn,
bấm id model để thử) đã được áp nguyên văn sang `proxies/fusebox`; 2 test của nó qua. Một test
khác (`ui-banked-reset-policy.test.cjs`, "Codex confirmation names the reset that expires
first") hỏng trên máy này cả khi có lẫn không có thay đổi đó: nó so ngày theo UTC, máy ở UTC+7.
Không mang sang: `docs/Kiro-Go/` (23 MB, bản chép Kiro-Go có cả thư mục `auth`, `data`),
`HANDOFF.md` (có tên tài khoản), worktree `kiro-stream-estimate`.

**Provider mặc định chuyển sang Fusebox (21/11/2026).** User chốt bỏ Kiro-Go vì Fusebox đã có
provider Kiro. Chỉ đổi cấu hình trong `~/.hcodex`, không build lại lõi (bản backup cạnh mỗi file,
đuôi `.bak-20261121-fusebox`):

| File | Trước | Sau |
|---|---|---|
| `config.toml` | `model = "deepseek-3.2"`, không có `model_provider` (tức `local-proxy`, Kiro-Go `:8181`) | thêm `model_provider = "hibox"`; model giữ nguyên vì Fusebox cũng có `deepseek-3.2` |
| `config.toml` `[agents]` | `default_subagent_model = "claude-sonnet-5.5"` | `"claude-sonnet-5-5"` (tên của Fusebox) |
| `kr.config.toml` | `claude-opus-5.5` trên `local-proxy` | `claude-opus-5-5` trên `hibox` |
| `sonnet.config.toml` | `claude-sonnet-5.5` trên `local-proxy` | `claude-sonnet-5-5` trên `hibox` |
| `smoke-turns.txt` | 2 dòng | thêm `hibox deepseek-3.2`, `hibox claude-sonnet-5-5` |

Quy tắc đổi tên model giữa hai proxy: Kiro-Go viết `claude-opus-5.5`, Fusebox viết
`claude-opus-5-5`; Kiro-Go có biến thể `-thinking` và `-effort-<mức>`, Fusebox có hậu tố
`-low/-medium/-high/-max`; `deepseek-3.2`, `glm-5`, `kimi-k3`, `minimax-m2.5`, `gpt-5.6-*` trùng tên.
10 role trong `~/.hcodex/agents/` vốn đã chạy trên `hibox` từ trước nên không phải sửa.

Kiểm sau khi đổi, bằng lượt thật: `hcodex exec` không cờ ra `provider: hibox`, `deepseek-3.2`,
trả "pong" 11 giây; `-p kr` ra `claude-opus-5-5`, `-p sonnet` ra `claude-sonnet-5-5`; một lượt
bảo spawn sub-agent thì thread con chạy `claude-sonnet-5-5` trên `hibox` và trả kết quả về cha;
`harness-test.sh --live` qua (ca `LV-13`, `LV-14` giờ đối chiếu với catalog của `hibox`).

Lưu ý rút ra khi kiểm: `hcodex exec --ephemeral` **không spawn được sub-agent** ("no rollout
found for thread id …": phiên không ghi rollout thì con không nạp được ngữ cảnh của cha). Lần
thử đầu tao dùng `--ephemeral`, model báo lỗi rồi tự bịa câu trả lời của sub-agent.

**Kiro-Go đã tắt (21/11/2026, user bảo tắt).** `launchctl disable gui/$(id -u)/com.hiepln.kiro-go`
rồi `launchctl bootout …`: job không còn nạp, cổng 8181 không ai nghe, và nó không tự chạy lại
khi đăng nhập. Plist, binary và repo `~/github/Kiro-Go` vẫn nguyên. Bật lại: `launchctl enable
gui/$(id -u)/com.hiepln.kiro-go` rồi `launchctl bootstrap gui/$(id -u)
~/Library/LaunchAgents/com.hiepln.kiro-go.plist`. Job `dev.kiro.harness-provider` (cổng 5479) là
dịch vụ khác, không đụng.

Đi kèm:

- `[tui] model_picker_providers` bỏ `local-proxy`, còn `["cliproxy", "hibox"]` (backup
  `config.toml.bak-20261121-kirogo-off`).
- `harness-smoke.sh`: bước kiểm danh sách model giờ lấy **provider mặc định trong
  `~/.hcodex/config.toml`** khi có khai (`model/list` qua app-server trên home thật, phải có
  model mặc định trong đó; provider không trả lời khi hỏi thẳng thì WARN). Chỉ khi config không
  khai provider mới thử proxy mặc định của binary ở `:8181` như cũ. Sau khi tắt Kiro-Go smoke
  ra: `model/list: 59 models from the configured default provider hibox`, 4 lượt thật qua
  `hibox` đều ok, `smoke: PASS`.

Những thứ còn trỏ vào `:8181`, giờ sẽ không chạy cho tới khi bật lại Kiro-Go:

- Mặc định trong binary (`local-proxy`): chỉ có tác dụng khi `config.toml` không khai
  `model_provider`, ví dụ một home trống.
- Profile `proxy.config.toml` (`claude-opus-5-thinking` trên `local-proxy`): model này Kiro-Go
  cũng không còn, profile đã chết từ trước.
- Phiên cũ ghi trên `local-proxy`: mở lại sẽ gọi `:8181`. Trong TUI đổi sang model của `hibox`
  bằng `/model` (fork sang provider khác, giữ hội thoại).
- OpenViking: `~/.openviking/ov.conf` trước gọi VLM và query planner qua `:8181`. Đã đổi cả hai
  sang `http://127.0.0.1:8317/v1`, model `claude-sonnet-5-5` (backup `ov.conf.bak-20261121-fusebox`;
  Fusebox trả lời `/v1/chat/completions` cho model này, 4 giây). **Trường `api_key` chưa đổi**:
  vẫn là giá trị giả dùng cho Kiro-Go, Fusebox sẽ từ chối. Server OpenViking không còn chạy và
  plugin đã gỡ cùng ngày (xem ghi chú đầu mục OpenViking); khi cài lại thì chép key Fusebox vào
  hai trường `api_key` rồi mới khởi động.

Quay lại cấu hình cũ: chép các file `.bak-20261121-fusebox` đè lên file gốc và bật lại Kiro-Go.

Chưa làm: cài binary build từ repo này lên proxy đang chạy (`scripts/fusebox.sh install`, cùng
source với bản đang chạy cộng thay đổi UI ở trên); đổi mặc định trong binary khỏi `:8181`;
trang usage, đăng nhập tài khoản và thêm key của Fusebox trong app (Accounts và Settings đã có, 23/11); test hcodex ↔ Fusebox thật trong bộ test
harness (hiện chỉ có lượt thật qua `harness-smoke.sh` và ca `LV-22`).

## Yêu cầu

- Rust toolchain: repo pin `1.99.1` trong `codex-rs/rust-toolchain.toml`
  (rustup tự tải khi build lần đầu).
- Proxy Responses API đang chạy ở `http://127.0.0.1:8181/v1`
  (`GET /v1/models` để xem model có sẵn: claude-*-5, gpt-5.6-*, …).

## Build & cài

```bash
cd ~/github/codex/codex-rs

# V8 cho code-mode host: crate `v8` cần lib tĩnh prebuilt do OpenAI host
# (asset trên denoland/rusty_v8 không có cho bản này -> 404). Tải 1 lần:
V=$(grep -A1 '^name = "v8"$' Cargo.lock | sed -n 's/^version = "\(.*\)"/\1/p')   # 152.2.0 lúc viết
D=~/.cargo/.rusty_v8/codex-v$V; mkdir -p $D
B=https://github.com/openai/codex/releases/download/rusty-v8-v$V
T=aarch64-apple-darwin; P=ptrcomp_sandbox_release
( cd $D && curl -fsSL -O $B/librusty_v8_${P}_${T}.a.gz \
        && curl -fsSL -O $B/src_binding_${P}_${T}.rs \
        && curl -fsSL -O $B/rusty_v8_${P}_${T}.sha256 \
        && shasum -a 256 -c rusty_v8_${P}_${T}.sha256 )
export RUSTY_V8_ARCHIVE=$D/librusty_v8_${P}_${T}.a.gz
export RUSTY_V8_SRC_BINDING_PATH=$D/src_binding_${P}_${T}.rs

# release (khuyên dùng; lần đầu 15–30 phút, sau đó incremental nhanh)
cargo build --release --bin hcodex --bin codex-code-mode-host
# cài: copy vào ~/.hcodex/bin (độc lập với target/, xoá target thoải mái) rồi symlink lên PATH;
# code-mode host phải nằm cạnh hcodex (codex tìm nó trong cùng thư mục). Script sync làm y vậy.
mkdir -p ~/.hcodex/bin && cp -p target/release/{hcodex,codex-code-mode-host} ~/.hcodex/bin/
ln -sf ~/.hcodex/bin/hcodex ~/.cargo/bin/hcodex
ln -sf ~/.hcodex/bin/codex-code-mode-host ~/.cargo/bin/codex-code-mode-host

# hoặc debug (build nhanh hơn, binary to hơn, chạy chậm hơn)
cargo build --bin hcodex
ln -sf ~/github/codex/codex-rs/target/debug/hcodex ~/.cargo/bin/hcodex
```

`~/.cargo/bin` đã có trong PATH (vì `cargo` chạy được). Mở tab terminal mới
(hoặc `hash -r`) rồi kiểm tra:

```bash
which hcodex && hcodex --version
```

Mỗi lần sửa code harness: build lại **rồi copy lại** vào `~/.hcodex/bin` (hai lệnh `cargo build
--release` và `cp` ở trên). `~/.cargo/bin/hcodex` trỏ vào bản copy đó, không trỏ vào `target/`.
Trên Mac, ghi đè thẳng lên binary đang chạy có thể làm nó bị hệ thống giết lúc mở: copy ra tên
khác rồi `mv` (`scripts/sync-upstream.sh --build-only` làm sẵn cả hai việc).

## Bản dựng sẵn cho Mac + Windows: GitHub Release (07/11/2026)

Không cần build trên từng máy nữa. Sửa source ở máy nào cũng được (Mac hay Windows), push
`my-harness`, đánh tag `hcodex-vX.Y.Z` → GitHub Actions (runner của GitHub, fork public nên
miễn phí) build **cả 2 bản** và đăng lên
<https://github.com/hiepnhoc/codex/releases>:

| Asset | Nội dung |
|---|---|
| `hcodex-aarch64-apple-darwin.tar.gz` | `hcodex`, `codex-code-mode-host` (Mac Apple Silicon) |
| `hcodex-x86_64-pc-windows-msvc.zip` | `hcodex.exe`, `codex-code-mode-host.exe`, 3 helper sandbox Windows |
| `install.sh`, `install.ps1`, `SHA256SUMS.txt` | installer + checksum |

Workflow: `.github/workflows/hcodex-release.yml` (chạy khi push tag, hoặc bấm *Run workflow*
trong tab Actions và nhập version). Nó ghi version từ tag vào `codex-rs/Cargo.toml` **chỉ trong
lúc build** (repo vẫn `0.0.0`) để `hcodex --version` ra số thật và check update hoạt động;
bản build từ source (`0.0.0`) không bao giờ check update.

```bash
# phát hành: từ my-harness đã push
git tag hcodex-v0.1.0 && git push origin hcodex-v0.1.0
# ~1–3 giờ trên runner miễn phí (lần đầu lâu nhất, có cache cargo cho lần sau)
```

Cài lần đầu / cập nhật tay:

```bash
# Mac
curl -fsSL https://github.com/hiepnhoc/codex/releases/latest/download/install.sh | sh
HCODEX_RELEASE=0.1.0 sh -c "$(curl -fsSL https://github.com/hiepnhoc/codex/releases/download/hcodex-v0.1.0/install.sh)"  # bản cụ thể
```

```powershell
# Windows (PowerShell thường, không cần Admin)
irm https://github.com/hiepnhoc/codex/releases/latest/download/install.ps1 | iex
```

Installer tải asset + `.sha256`, kiểm checksum, backup binary cũ vào `~/.hcodex/backup`, cài
vào `~/.hcodex/bin` (Mac symlink sang `~/.cargo/bin` hoặc `~/.local/bin`; Windows thêm
`%USERPROFILE%\.hcodex\bin` vào PATH user), xoá `models_cache*.json`. Trên Windows, exe đang
chạy được rename thành `.old` rồi mới ghi exe mới (nên *Update now* từ trong hcodex vẫn được).

Tự cập nhật: hcodex (bản release, không phải `0.0.0`) check
`api.github.com/repos/hiepnhoc/codex/releases/latest` tối đa 1 lần / 20 giờ, có bản mới thì
hiện prompt lúc khởi động; chọn *Update now* là nó chạy đúng installer trên khi thoát. Tắt bằng
`check_for_update_on_startup = false`.

Lưu ý Windows native: hooks, `scripts/*.sh`, `ocr-safe.sh` của harness là bash → cài
**Git for Windows** để có `bash` trên PATH; sandbox dùng helper Windows đi kèm zip. Bản
Linux/WSL2 không còn trong release (build từ source theo mục dưới nếu cần).

### Khi GitHub không có máy: phát hành từ máy mình (30/12/2026)

Bản 0.1.8 kẹt ba ngày vì GitHub không cấp được máy macOS arm64 cho job build Mac (mỗi lần xếp
hàng 15 phút rồi bị bỏ, "capacity constraints"). `scripts/release-local.sh` làm đúng các bước
của `hcodex-release.yml` trên máy của mình, cho ra đúng những file đó:

```bash
# Trên Mac (Apple Silicon), trong checkout my-harness mới nhất:
scripts/release-local.sh build 0.1.8 --ref <commit>    # build, đóng gói, chạy bộ test trên file vừa đóng gói
scripts/release-local.sh upload 0.1.8                  # đưa vào bản NHÁP của release

# Trên Windows (Git Bash): bản CI đã build, hoặc `build` như trên Mac
scripts/release-local.sh fetch-ci 0.1.8 <id của run hcodex-release>
scripts/release-local.sh verify 0.1.8
scripts/release-local.sh upload 0.1.8

# Trên máy nào cũng được, khi bản nháp đã đủ hai nền tảng:
scripts/release-local.sh status 0.1.8
scripts/release-local.sh publish 0.1.8 --dry-run       # xem trước ghi chú, không đổi gì
scripts/release-local.sh publish 0.1.8
```

- **Không đụng checkout đang làm việc.** Build chạy trong một git worktree của đúng commit đó,
  dưới `~/hcodex-release/` (đổi bằng `HCODEX_RELEASE_DIR`); số phiên bản chỉ được ghi vào
  worktree và được trả lại trước khi bộ test đọc cây source. V8 dựng sẵn được tải và đối chiếu
  checksum với danh sách trong repo, như action `setup-rusty-v8` làm trên máy GitHub.
- **Mỗi máy tự kiểm file của nền tảng mình.** `upload` chỉ nhận file đã qua bộ test harness
  trên chính máy đó (đúng sha256, đúng commit), và chỉ vào bản nháp của cùng commit. Bản nháp
  không hiện ra ngoài và `releases/latest` không trỏ tới nó, nên `hcodex update` chưa thấy gì.
- **`publish` kiểm lại rồi mới công bố:** đủ hai file nén, hai `.sha256`, hai bản ghi kết quả
  test; sha256 trong bản ghi khớp với `.sha256` và với digest GitHub tự tính; dòng kết quả là
  "0 failed". Sau đó nó thêm `install.sh`, `install.ps1`, `SHA256SUMS.txt`, công bố, và xoá hai
  bản ghi, để release có đúng các file như release do workflow làm.
- **Tag mới làm workflow chạy lại.** Công bố tạo tag `hcodex-v*`, và tag đó khởi động
  `hcodex-release.yml`. Workflow từ commit này trở đi tự dừng khi thấy release đã công bố; tag
  ở commit cũ hơn thì không, nên `publish` huỷ run đó sau khi công bố.
- Test: `RL01`–`RL08` (`test_release_local_unit.py`), với một `gh` giả, không build gì. Lệnh
  `fetch-ci` và `verify` đã chạy thật trên Windows với bản 0.1.8. **Chưa** chạy thật: `build`
  trên máy nào, và mọi thứ trên macOS.

## Model rẻ code tốt: apply_patch dạng function, lọc tool-call rơi vào text, bench theo model (05–06/12/2026)

Mục tiêu của hcodex là dùng model rẻ (Gemini, DeepSeek, GLM...) qua proxy mà vẫn code được. Ba
việc đầu của lộ trình đó:

| Việc | Ở đâu | Vì sao |
|---|---|---|
| `apply_patch` cho mọi model qua proxy, dạng **function** một tham số `input` | `model-provider/src/local_proxy_models.rs` (gán `apply_patch_tool_type`), `core/src/tools/flat_namespaces.rs` (`freeform_as_function_spec`, `freeform_call_input`), `router.rs` (`freeform_function_names`: call trả về dạng function được đổi lại thành payload `Custom` cho handler) | Upstream chỉ còn kiểu `Freeform` (tool `custom` của OpenAI), gateway bỏ qua kiểu đó nên model qua proxy không có `apply_patch`, phải sửa file bằng shell: gpt-6.1-sol gọi `apply_patch` như lệnh PowerShell và hỏng, file sửa bằng `Set-Content` không sinh `fileChange` cho app |
| Cắt opener tool-call rơi vào text | `core/src/session/hcodex_leaked_markup.rs` (`strip_leaked_tool_markup`, áp ở `OutputItemDone` cho provider không phải OpenAI) | DeepSeek qua Fusebox kết thúc message bằng `<｜DSML｜function_calls` (call thật đến riêng sau đó); rác này vào transcript và app |
| Tool call sai JSON được trả lỗi để model gọi lại | có sẵn upstream (`FunctionCallError::RespondToModel`) | chỉ thêm test pin lại |

Bench vòng 1 lộ thêm ba việc, sửa ngày 06/12 (vòng 2):

| Thấy gì | Sửa ở đâu |
|---|---|
| Handler `apply_patch` trả `custom_tool_call_output` trong khi call trong history là `function_call` → output mồ côi, history normalize đóng call thành "aborted", model gọi lại (glm-5: 22 patch → 29 tool lỗi) | `tools/parallel.rs`: output của tool mà router đã đưa ra dạng function được đổi lại thành `function_call_output` (`responds_as_function` trong `router.rs`) |
| deepseek-3.2, minimax-m2.5 viết unified diff (`--- a/x`, `+++ b/x`, `@@ -7,7 +7,7 @@`), patch trong code fence, thiếu `*** Begin/End Patch` → 0/4 task sửa file; grammar của apply_patch nằm trong `format` của tool `custom`, tool function không có chỗ cho nó | `tools/apply_patch_compat.rs`: sửa envelope trước khi parse (unified diff → hunk Update/Add/Delete File, header `@@ -a,b +c,d @@` → `@@` trống, bỏ fence, thêm Begin/End; input đúng giữ nguyên); description của tool function kể format kèm ví dụ (`flat_namespaces.rs`) |
| Model bịa MCP server `filesystem`/`workspace` để đọc file (config có `[mcp_servers.jira]` nên `read_mcp_resource` được chào) | `handlers/mcp_resource.rs`: lỗi liệt kê server có thật và chỉ dùng shell |

Test: `RQ09`–`RQ14` trong `scripts/harness-tests/test_request_tools.py` (RQ09/RQ11 đỏ trên 0.1.4; RQ10 đỏ
trên vòng 1 ở Linux CI, chính là lỗi output ở trên; RQ13 bắt được lỗi `@@ def f():` khi chạy CI), unit
test `flat_namespaces_tests.rs`, `apply_patch_compat_tests.rs`, `parallel.rs`. Bài học: RQ10 từng bị skip
trên Windows nên lỗi chỉ lộ ở CI Linux — giờ chạy cả trên Windows bằng cờ bypass sandbox.

**Sửa sau khi đọc lại trên máy Mac (07/12/2026):**

| Lỗi | Sửa |
|---|---|
| Patch đúng định dạng nhưng bọc trong ``` (hoặc có câu chữ trước/sau) bị trả về nguyên cả lớp bọc → parser từ chối | `apply_patch_compat.rs`: `patch_between_markers` lấy đoạn từ `*** Begin Patch` đầu tới `*** End Patch` cuối; đã bóc gì thì trả patch trần |
| Unified diff xoá dòng `-- ghi chú` (SQL, Lua) ra dòng `--- ghi chú`, bị hiểu là tên file cũ → dòng xoá biến mất | `--- x` chỉ là header khi dòng **ngay sau** là `+++ y`; `+++ y` chỉ là header khi đứng ngay sau `--- x` |
| Tool freeform nằm trong namespace: `responds_as_function` hỏi sau khi tên đã đổi về namespace → output vẫn là `CustomToolCallOutput` | `parallel.rs`: hỏi theo tên model gọi, rồi mới `canonicalize_flat_call` (chưa có test riêng) |
| Thẻ `<think>` bị xoá cả khi model đang **viết về** thẻ đó | `strip_leaked_reasoning_tags` bỏ qua phần nằm trong backtick (inline và fence) |
| 12 unit test mới không chạy ở đâu cả | thêm `apply_patch_compat hcodex_nudge hcodex_freeform` vào bộ lọc `--lib` (nay ở `scripts/harness-unit-groups.txt`, dùng chung cho CI và gate) |

`Swatinem/rust-cache` ghim theo SHA (v2.9.3) ở cả hai workflow, như các action khác.

### Bench theo model: `scripts/harness-bench/`

Bộ này **chỉ đo**, không đổi harness: chạy `hcodex exec` thật với từng `provider:model` trên task có
đáp án (sửa bug có test, thêm hàm theo spec, đổi tên key qua 3 file, tìm hàm gọi gián tiếp), chấm bằng
unittest thật hoặc so khớp câu trả lời, đọc rollout để đếm tool call, tool call lỗi, patch; ra
`results.jsonl` + `summary.md` theo lần chạy. Dùng để so model với nhau và so harness trước/sau
một thay đổi. Cách chạy và cách thêm task: `scripts/harness-bench/README.md`. Provider từ chối model
được tách khỏi pass rate với lý do `quota` (429) hay `incompatible` (400); `--resume <run>` chạy tiếp
một lần đo bị cắt (máy tắt).

Kết quả 05–06/12 trên hibox (58 model, 17 model được phục vụ, 4 lần đo): `scripts/harness-bench/REPORT-2026-12-06.md`.
Tóm tắt: 14/17 model đạt 4/4 cả trước và sau vá (họ làm được bằng shell), nhưng sau vá họ dùng patch
thay cho `Set-Content`; deepseek-3.2 0/4 → 3/4 và minimax-m2.5 0/4 → 2/4 nhờ sửa envelope patch;
glm-5 3/4 (luôn sai ở task tìm hàm gọi gián tiếp). Model rẻ đáng dùng: gpt-6.1-terra, kimi-k3,
gpt-6.2-astra (20–30 k token/attempt, 4/4). Việc còn lại cho lộ trình: model dừng giữa việc không gọi
tool (deepseek), message cuối rỗng (minimax), sai kết luận khi tìm kiếm (glm-5) → bước 2 (gate kiểm
chứng) và bước 3 (leo thang model).

Bậc khó và provider mới (21/12/2026). Bốn task cũ không còn xếp hạng được: 20 trên 21 model của
provider `nexus` qua 4/4. Thêm 5 task có ca ẩn trong bộ chấm: `fix-cross-module-bug`,
`implement-from-spec`, `root-cause-from-logs` (lập trình), `trace-config-flow`, `docs-synthesis`
(nghiên cứu). `scripts/harness-bench/probe.py` liệt kê model của một endpoint, thử tool call từng
model và dựng một `CODEX_HOME` riêng cho bench (bản sao cấu hình thật + block provider), nên không
phải sửa `~/.hcodex/config.toml`; key đọc từ file, không in ra. Skill `$model-bench`
(`docs/hcodex-skills/model-bench/`, cài bằng `cp -R docs/hcodex-skills/model-bench ~/.hcodex/skills/`)
chạy cả quy trình: dò, vòng cơ bản, vòng khó, đo lặp, viết báo cáo. Test `BN37`–`BN55`.
Kết quả trên nexus: `scripts/harness-bench/REPORT-2026-12-21-nexus.md`. 21 model gọi được tool;
ở bậc khó (210 attempt) 13 model đạt 10/10, nhanh nhất là `muse-spark-open`, `ember-1`,
`deepseek-v4p1-flash`, `qwen4-max` (19–29 giây mỗi task). Không nên dùng cho agent:
`minimax-m3p1-flash`, `glm-5p3-flash` (7/10), `nemotron-lightning-3p5-30b-a3b` (6/10). `kimi-k3`
lập trình 6/6 nhưng `docs-synthesis` 0/2. Bậc khó vẫn chưa tách được nhóm 10/10.
Cột "tool errors" của bench đếm lệnh shell trả mã khác 0 (ví dụ `git diff` ngoài repo git), không
phải lỗi giao thức.

Phát hành: 0.1.4 chưa bao giờ publish (job Publish chết SIGPIPE ở `git log | head -60` với pipefail,
sửa thành `-n 60`); 0.1.5 dispatch 06/12 với toàn bộ vá trên. CI Linux: sau khi restore cache cargo
phải xóa output build-script của `v8` để nó giải nén lại `librusty_v8.a`.

## Bước 2 của lộ trình: turn bỏ dở được nhắc tiếp (06/12/2026)

Bench theo model lộ một kiểu rớt không phải do model yếu mà do turn **kết thúc nhầm**: sau khi
dùng tool, deepseek-3.2 trả "Now let me check the client.py file:" rồi hết (tool call phía sau
không tới — qua Fusebox nó rớt cách bước), minimax-m2.5 trả message rỗng hoặc đúng chữ `(empty)`
(câu trả lời nằm trong reasoning). Với codex gốc đó là hết turn; người dùng phải gõ "tiếp".

| Việc | Ở đâu |
|---|---|
| Sau ít nhất một tool call trong turn, nếu response không có tool call và text cuối là rỗng / `(empty)` / dòng cuối **báo một hành động** (kết thúc bằng `:` hay `...`, hoặc mở đầu "let me / I'll / I need to…" không có mệnh đề sau) thì hcodex gửi thêm một request với message user `[hcodex] Your last reply ended with "…" and no action followed. Continue: …`. Tối đa 5 lần **liên tiếp** (không có tool call nào ở giữa) và 30 lần cho cả turn, chỉ với provider không phải OpenAI, cờ `[features] hcodex_unfinished_turn_nudge = false` để tắt | `core/src/session/hcodex_nudge.rs`: `hcodex_unfinished_turn_nudge`, `hcodex_line_announces_an_action`, `hcodex_nudge_entry`; ngân sách trong `core/src/session/hcodex_nudge_budget.rs`; cờ trong `features/src/lib.rs` |
| Nudge nằm **trong vòng lặp turn** và được ghép vào đầu request kế, không qua hàng đợi pending input của session: sau một final answer turn không nhận input xếp hàng nữa (dồn sang turn sau) — đúng lúc nudge cần chạy | `run_turn`: `hcodex_pending_nudge` |
| `</think>` gateway để lọt cuối text của DeepSeek bị bỏ, chữ giữ nguyên | `strip_leaked_reasoning_tags` |

Không nhắc: câu trả lời thật ("Done: the file is fine."), "Let me know if…", câu hỏi, dòng có mệnh đề
sau ("I'll be honest: …"), và turn không dùng tool (một reply "Options:" không bị nhắc). Test
`RQ15`–`RQ18`, unit test `hcodex_nudge_tests.rs`.

Đo (3 model rẻ, binary cuối ngày 06/12): minimax-m2.5 2/4 → 4/4 rồi 3/4 (dao động), deepseek-3.2
được nhắc 1–2 lần mỗi task; với cap 2 nó vẫn rớt vì cứ hai bước lại rớt một; cap 5 ở
`REPORT-2026-12-06.md` phần cuối. Nudge mỗi lần tốn một request; nó là mạng lưới đỡ, không thay
được một provider dịch tool call đúng.

### Ngân sách nudge: đếm lần liên tiếp, không đếm cả turn (25/12/2026)

Bản đầu cho 5 nudge **cho cả turn** (`HCODEX_MAX_NUDGES`) và không bao giờ trả lại. Một model cứ
hai bước rớt một bước thì ở task dài hết 5 lần dù lần nhắc nào cũng có tác dụng: sau nudge thứ
năm, câu báo việc kế tiếp là hết turn. Con số 5 vốn để chặn một model **không chịu đi tiếp**, không
phải để giới hạn độ dài task.

Giờ ngân sách là `HcodexNudgeBudget` (`core/src/session/hcodex_nudge_budget.rs`):

| Hàm | Khi nào | Làm gì |
|---|---|---|
| `went_on()` | response có tool call | đưa bộ đếm "liên tiếp" về 0 |
| `has_room()` | trước khi nhắc | còn chỗ khi liên tiếp < 5 **và** cả turn < 30 |
| `spend()` | khi nhắc | tăng cả hai bộ đếm |

Trần 30 cho cả turn giữ một model xen kẽ "một tool call, một câu báo việc" mãi mãi không biến một
turn thành vô hạn. `run_turn` chỉ còn ba lời gọi vào struct này.

Test: `hcodex_nudge_budget_tests.rs` (4 test, nằm trong nhóm `hcodex_nudge` của
`scripts/harness-unit-groups.txt`), suite `RQ25` (7 lần [tool call, câu báo việc] rồi câu trả lời
thật: 15 request, 7 nudge; bản cũ dừng ở nudge thứ 5) và `RQ26` (5 câu báo việc liền nhau không có
tool call: 7 request, 5 nudge, rồi thôi). Cả hai, cùng `RQ15`–`RQ24`, qua trên binary release build
từ cây này ngày 26/12/2026.

Bản vá do một phiên Claude khác viết trong worktree riêng và được áp nguyên văn; con số bench trong
doc comment của file (deepseek-3.2, 14 attempt) là của phiên đó, ở đây chưa chạy lại.

**Hai kiểu rớt nudge chưa bắt**, thấy khi chạy app thật ngày 25/12 (Main là deepseek-3.2 qua hibox,
binary 24/12, đọc lại từ file rollout):

| Reply cuối của model | Vì sao không được nhắc |
|---|---|
| `The sub-agent is still running. Since 40 seconds have likely already passed, let me check if it's completed its task by sending it a follow-up message.` | Câu báo việc nằm **giữa dòng**. `hcodex_line_announces_an_action` chỉ nhận dòng **mở đầu** bằng "let me / I'll…", và loại dòng có `. ` ở giữa |
| `I'll spawn a third sub-agent as requested.` (reply đầu tiên của turn, hai turn liền) | Turn đó chưa có tool call nào, mà nudge chỉ xét **sau ít nhất một tool call** (để một câu chat "I'll keep that in mind." không bị nhắc) |

Kiểu thứ hai sửa ngày 31/12/2026. Kiểu thứ nhất sửa ngày 01/01/2027, sau khi đo trên các câu trả
lời đã ghi của bench 30/12. Xem hai mục dưới.

### Lượt mở đầu bằng một lời hứa rồi dừng (31/12/2026)

Phiên thật ngày 31/12 (`amazon-ergo` qua `hiboxon`, đọc lại từ rollout): người dùng xin một file,
model trả "Tao sẽ tạo một file Markdown… ở thư mục gốc…" rồi hết lượt; hỏi "xong chưa" thì "Tao
tạo ngay `HCODEX-EVALUATION.md`…" rồi lại hết lượt. Sáu lượt liền như vậy, mỗi lượt 58–100 token
ra, không tool call nào. Reasoning ghi model định "delegating to the dev agent" theo routing trong
hướng dẫn của người dùng, nhưng không gọi tool mở agent và cũng không tự ghi. Nudge cũ không chạm
tới vì lượt chưa có tool call.

| Hành vi | Ở đâu |
|---|---|
| Lượt **chưa có tool call nào**, reply không kèm tool call và có một câu **mở đầu** ở ngôi thứ nhất, thì tương lai hoặc đang làm, và trong 4 từ kế có một động từ làm việc (`I'll / I will / I'm going to / let me` + create, write, run, check, spawn…; `tao/tôi/mình/em sẽ`, `để tao…`, `tao đang…`, `tao … ngay` + tạo, ghi, viết, sửa, chạy, kiểm, đọc…) thì hcodex gửi thêm một request: `[hcodex] Your last reply said "…" but made no tool call, so nothing has been done. Do it now with tool calls. If you are waiting for the user's answer, or there is nothing to do, say so in one line.` | `core/src/session/hcodex_nudge.rs`: `hcodex_nudge_for_reply`, `hcodex_promise_without_a_start` |
| Không nhắc khi: reply dài hơn 600 ký tự, kết thúc bằng `?`, có lời mời ("let me know", "nếu mày muốn", "nếu cần"…) hoặc cụm cho thấy đang chờ người dùng ("once you confirm", "if you approve", "khi mày đồng ý"…, xem mục dưới), đang ở Plan mode, hoặc lượt đã được nhắc một lần. **Mỗi lượt tối đa một lần**: model hứa lần hai thì lượt kết thúc như cũ | `HcodexNudgeBudget::untouched` |
| Cùng cờ và cùng phạm vi với nudge cũ: `[features] hcodex_unfinished_turn_nudge = false` để tắt, chỉ với provider không phải OpenAI | `turn.rs` |

Giá phải trả: một câu chat kiểu "I'll check that next time." bị nhắc nhầm thì tốn thêm một request
và model trả lời lại một dòng. Test: `hcodex_nudge_tests.rs` (`promise_without_a_start`, 4 test,
gồm đúng các câu của phiên trên) và `core/tests/suite/hcodex_nudge.rs`
(`hcodex_a_first_reply_that_only_promises_work_is_reminded_once`). **Chưa đo bằng bench và chưa
thử với model thật.**

### Câu báo việc ở cuối dòng, lời hứa đang chờ người dùng, và hai chỗ sửa quanh nudge (01/01/2027)

**Đo trước khi nới.** Bench 30/12 ghi lại câu trả lời cuối của 1.810 lượt hcodex (181 rớt, 1.629
qua). Chấm lại hai quy tắc trên đúng các câu đó, không gọi model:

| Quy tắc | Trúng lượt rớt | Trúng lượt qua |
|---|---|---|
| Đang có: reply rỗng | 25 | 6 |
| Đang có: dòng cuối báo việc | 7 | 3 |
| Mới: **câu cuối** của dòng cuối báo việc | 12 | 0 |

Quy tắc mới (`hcodex_last_sentence_announces_an_action`): lấy câu cuối của dòng cuối (sau `.`, `!`
hoặc `?`, một khoảng trắng và một chữ hoa), câu đó mở đầu bằng `let me`, `let's`, `I'll`, `I will`,
`I am going to`, `I'm going to` hoặc `I need to`. Không tính: "let me know", câu hỏi, câu phủ định
ngay sau phần mở đầu ("I will not change anything else."), và câu có `: ` (có mệnh đề sau). Vẫn
chỉ xét sau ít nhất một tool call và dùng chung ngân sách 5 lần liên tiếp, 30 lần một lượt. Lời nhắc
trích đúng câu đó. Đây là kiểu rớt thứ nhất trong bảng ngày 25/12 ở trên.

Con số 12 và 0 nói quy tắc trúng đúng chỗ trên dữ liệu đã ghi. Nó **chưa** nói nhắc xong thì lượt có
qua bài hay không: việc đó cần chạy model thật.

**Lời hứa đang chờ người dùng thì không nhắc.** "I'll create the file once you confirm." là model
đang đợi, không phải bỏ dở. Danh sách lời mời (`HCODEX_OFFERS`) thêm các cụm **có nhắc tới người
dùng**: `once you`, `after you`, `when you`, `as soon as you`, `until you`, `if you`, `you confirm`,
`your confirmation`, `you approve`, `your approval`, `your permission`, `your go-ahead`,
`your answer`, và tiếng Việt `khi mày/bạn/anh`, `mày/bạn/anh xác nhận|đồng ý|cho phép`,
`chờ|đợi mày/bạn/anh`. Từ trần như "confirm" hay "sau khi" không nằm trong danh sách: "I'll run the
tests to confirm the fix." và "Tao sẽ chạy test sau khi sửa file." vẫn được nhắc. Lời nhắc cũng nói
rõ lối ra: đang chờ người dùng thì trả lời một dòng.

**Hai chỗ sửa:**

| Lỗi | Sửa |
|---|---|
| Lời nhắc của quy tắc lời hứa mở đầu bằng `[hcodex] Your reply said "`, trong khi một tin được nhận là của harness nhờ phần mở đầu `[hcodex] Your last reply ` (`core/src/context/hcodex_nudge.rs`). Sau khi nén lịch sử hoặc mở lại phiên, tin đó bị tính là lời người dùng | Lời nhắc mở đầu như mọi lời nhắc khác. Phần mở đầu cũ vẫn được nhận, cho các phiên ghi bằng bản build ngày 31/12 và 01/01. Test `every_reminder_opens_the_way_a_harness_note_is_recognised` đỏ nếu một lời nhắc mới mở đầu khác đi |
| Điều kiện "lượt đã có tool call" (cho nudge và cho cổng kiểm tra) bật theo `needs_follow_up` của vòng lặp. Cờ đó cũng bật khi có tin steer hay thư của agent khác đang chờ, hoặc provider trả `end_turn = false`: một lượt chỉ chat vẫn bị coi là đã dùng tool | `SamplingRequestResult.hcodex_tool_called` chỉ bật khi response có một item cần chạy tiếp (một tool call). `turn.rs` dùng nó cho cả hai |

Test: `hcodex_nudge_tests.rs` (`an_announcement_at_the_end_of_a_line_is_unfinished_too`,
`a_last_sentence_that_closes_the_answer_is_left_alone`, các câu chờ người dùng trong nhóm
`promise_without_a_start`), `context/hcodex_nudge_tests.rs`, suite `RQ11`.

## Cổng kiểm tra: lệnh test của dự án có tiếng nói trước khi lượt kết thúc (28/12/2026)

Model nói "xong" chưa phải là bằng chứng. Bench 27/12 cho thấy sửa `apply_patch` không còn nâng tỉ
lệ qua bài, và nhiều lượt rớt là model báo xong khi test của bài còn đỏ. Cổng này là "bước 2" đã ghi
ở mục trên. Nó nằm trong harness, không nằm trong prompt: model không chọn được có bị kiểm hay không.

```toml
# ~/.hcodex/config.toml, hoặc .codex/config.toml của một dự án đã trust
[verify_gate]
command = "npm test && npm run lint"        # một chuỗi: chạy qua shell (sh -c, Windows: cmd /C)
# command = ["python3", "-m", "pytest", "-q"]   # một danh sách: chương trình và tham số, chạy thẳng
max_rounds = 2      # số lần đưa lỗi lại cho model trong một lượt (mặc định 2)
timeout_sec = 300   # quá giờ thì dừng lệnh (mặc định 300)
strict = false      # true: kết thúc mà chưa kiểm được thì là lỗi, `hcodex exec` thoát khác 0
```

| Tình huống | hcodex làm gì |
|---|---|
| Lượt có đổi file, model trả lời xong | chạy `command` ở thư mục làm việc của phiên |
| Lệnh thoát 0 | lượt kết thúc như thường, không thêm request nào |
| Lệnh thoát khác 0 | model nhận một tin của harness: lệnh, mã thoát, 40 dòng cuối của stdout và stderr; lượt chạy tiếp |
| Vẫn đỏ sau `max_rounds` lần | lượt kết thúc với câu trả lời cuối của model, người dùng thấy cảnh báo "still fails after N rounds". Với `strict = true`: thêm một lỗi, lượt không tính là thành công |
| Lệnh quá `timeout_sec`, hoặc không khởi động được | không đổ lỗi cho model: cảnh báo cho người dùng, lượt kết thúc. Với `strict = true`: là lỗi như dòng trên |
| Lượt không đổi file nào | không chạy. Trong repo git: so `git status` và HEAD lúc đầu lượt với lúc cuối, kèm **nội dung** (sha1) của từng file đang khác HEAD. File trên 4 MB, hoặc khi một lần so đã đọc 64 MB, thì so cỡ và giờ sửa. Ngoài git: lượt có gọi tool thì coi như có thể đã đổi |
| Sub-agent, phiên nội bộ (memory, review) | không chạy; thay đổi của sub-agent được kiểm ở cuối lượt của agent cha |

- Tin gửi model dặn rõ: không sửa hay xoá test cho qua; lỗi có sẵn từ trước và ngoài phạm vi thì để
  nguyên, nói đó là lỗi nào rồi trả lời. Nó là tin của harness như nudge (`HcodexNudge`), không tính
  là lời người dùng khi nén lịch sử.
- Lệnh chạy bằng quyền của người dùng, ngoài sandbox, giống hook: nó đến từ config, không đến từ model.
  Nhưng **thứ nó chạy** thì khác: lệnh test chạy test của dự án, mà test là file model có thể vừa viết
  trong chính lượt đó. Vậy cổng này không dành cho phiên mà sandbox là thứ giữ code của model ở trong:
  bật cổng ở đó là cho code của model một lối ra ngoài sandbox. (Chạy lệnh của cổng trong sandbox của
  phiên là hướng đúng, chưa làm: chưa thử được trên macOS và Linux từ máy này.)
- `[verify_gate]` đọc được từ `.codex/config.toml` của một dự án **đã trust**, ngang quyền với MCP server
  mà config dự án khai (cũng là lệnh chạy trên máy). Trust một repo lạ là cho nó cả hai.
- Mặc định cổng chỉ **khuyên**: hết vòng mà còn đỏ, quá giờ hoặc không chạy được thì người dùng đọc cảnh
  báo và lượt vẫn thành công. Script gọi `hcodex exec` muốn phân biệt "đã kiểm" với "chưa kiểm" thì đặt
  `strict = true`: các kết thúc đó thành lỗi và `exec` thoát khác 0. Lượt khi đó là một lượt lỗi như mọi
  lượt lỗi khác: câu trả lời của model vẫn được in ra, còn file của `-o` để trống, để script không lấy
  nhầm một câu trả lời chưa kiểm.
- Output của lệnh được giữ có trần: 64 KB cuối của mỗi luồng, model nhận 40 dòng (tối đa 4.000 ký tự)
  cuối. Lệnh in hàng trăm MB không làm phình bộ nhớ. Lệnh đã thoát mà còn tiến trình con giữ pipe (một
  server nó để lại) thì đọc thêm 2 giây rồi thôi, lượt không bị treo theo.
- Sửa một file mà giữ nguyên cỡ và giờ sửa (công cụ ghi lại giờ cũ, hoặc hai lần ghi trong cùng một
  tích tắc của hệ file) trước đây bị coi là không đổi gì và cổng không chạy. Giờ so theo nội dung.
- Mỗi vòng đỏ tốn thêm ít nhất một request và thời gian chạy test.
- Quá giờ, hoặc người dùng bấm Stop lúc lệnh đang chạy: dừng cả lệnh lẫn mọi tiến trình nó đẻ ra (job
  object trên Windows, process group trên Unix). Bản đầu chỉ dừng `cmd`/`sh`, nên `npm test` vẫn chạy
  ngầm (sửa 29/12/2026). Lệnh tự chạy xong thì server hay daemon nó để lại không bị đụng tới.
- **Chưa đo:** cổng này có nâng tỉ lệ qua bài của model yếu hay không. Bộ test chỉ chứng minh cơ chế
  (VG01–VG14 với provider giả, unit test của `hcodex_verify_gate`). Đo bật/tắt bằng model thật là việc
  tiếp theo. VG11–VG12: `strict`; VG13: lệnh in vài MB; VG14: sửa file giữ nguyên cỡ và giờ (01/01/2027).

Code: `codex-rs/core/src/session/hcodex_verify_gate.rs`, móc trong `core/src/session/turn.rs`; config
`VerifyGateToml` ở `codex-rs/config/src/types.rs`. Test: `scripts/harness-tests/test_verify_gate.py`,
`hcodex_verify_gate_tests.rs`, `config_hcodex_tests.rs`.

## Gọi tool không có thì được chỉ tool đang có, và `justification` thừa (01/01/2027)

Hai kiểu ma sát đo được ở bench 30/12 (1.810 lượt hcodex qua một proxy), không phải lỗi của model
mà là câu trả lời của harness không nói phải làm gì:

| Đo được | Trước | Giờ |
|---|---|---|
| qwen3-coder-next gọi `read_file` 228 lần trong 86 lượt; minimax-m2.1 gọi `view_file` và `read_file` 44 lần trong 75 lượt | `unsupported call: read_file`, và model gọi lại đúng tool đó | Dòng đầu giữ nguyên, thêm dòng hai chỉ tool của phiên làm được việc đó, ví dụ: ``There is no `read_file` tool in this session. To read a file, run a command with `exec_command`: `cat <path>`, or `Get-Content <path>` in PowerShell.`` |
| 239 lần bị từ chối vì gửi `justification` mà không xin quyền; 118 lần bị từ chối tiếp ngay sau đó | Lời từ chối mở đầu bằng cách xin `require_escalated`; model làm theo thì lại bị từ chối khi chính sách duyệt không cho xin | "Gửi lại đúng lệnh đó, bỏ `justification`" đứng trước; cách xin quyền chỉ còn là phần trong ngoặc |

- Gợi ý theo bốn nhóm tên (đọc file, liệt kê và tìm, ghi và sửa file, chạy lệnh) trong
  `core/src/tools/hcodex_unknown_tool.rs`. Tên không nằm trong danh sách thì không có gợi ý, câu trả
  lời như cũ. Gợi ý chỉ nêu tool mà phiên **đang có** (`exec_command`, `shell_command` hoặc `shell`;
  `apply_patch` cho nhóm ghi): phiên không có tool chạy lệnh thì không gợi ý chạy lệnh.
- Chỉ áp dụng cho tên ở namespace mặc định; tool MCP gọi sai tên vẫn nhận câu của upstream.
- `justification` vẫn bị từ chối như upstream (upstream có test cho việc đó); chỉ đổi lời khuyên.
  Test upstream `unified_exec_rejects_justification_without_sandbox_permissions` được sửa theo câu mới.
- **Chưa đo:** hai câu mới có làm số lần gọi lại giảm hay không. Cần chạy model thật.

Code: `core/src/tools/hcodex_unknown_tool.rs`, một đoạn móc trong `core/src/tools/registry.rs`, câu
trong `core/src/tools/handlers/mod.rs`. Test: `hcodex_unknown_tool_tests.rs` (nhóm `hcodex_unknown_tool`
của `scripts/harness-unit-groups.txt`), suite `RQ31` và `RQ32`.

## `apply_patch` báo "Success" mà mất file, cắt file hoặc sửa nhầm chỗ (01/01/2027)

Lượt rà CLI ngày 01/01/2027 cho `apply_patch` ăn những dạng mà model chưa học ngữ pháp hay viết.
Năm dạng được trả lời "Success" trong khi file bị xoá, bị ghi thiếu hoặc bị sửa ở chỗ khác; hai dạng
bị từ chối đúng nhưng lời từ chối không giúp được gì. Cả bảy tái hiện được bằng provider giả trên
bản build cùng ngày, và giờ là bảy ca `RQ33`–`RQ39` của suite.

| Model gửi | Trước | Giờ |
|---|---|---|
| `*** Move to: ./a.py` dưới `*** Update File: a.py`, hoặc diff `--- a.py` / `+++ ./a.py` | Ghi file rồi xoá chính nó: `a.py` mất, "Success" | Sửa tại chỗ, không còn bước xoá |
| `--- a/Readme.md` / `+++ b/README.md` ở nơi hai tên là một file (Windows, macOS mặc định) | File mất hẳn, "Success" | Từ chối trước khi ghi, file nguyên vẹn; câu trả lời nói lý do và bảo đổi tên bằng lệnh shell |
| Hai hunk viết ngược thứ tự file, phía dưới có một hàm giống hàm định sửa | Hunk sau bị cắt đôi rồi áp vào hàm giống đó, "Success" | Từ chối với gợi ý `put the hunks in file order`; file nguyên vẹn |
| Diff tạo file mới, một dòng quên dấu `+`, dòng `@@` không ghi số dòng | File được ghi thiếu đúng dòng đó, "Success" | Từ chối, không ghi file; câu trả lời nêu tên file và dòng thiếu `+` |
| File thứ hai của diff chỉ có dòng `diff --git`, không có cặp `---` / `+++` | Hunk của nó áp vào file đứng trên | Có header riêng, sửa đúng file |
| Patch bọc trong một khối ``` không đóng, thêm một README có khối code của riêng nó | File bị cắt tại dấu ``` cuối của khối code, "Success" | Ghi đủ file |
| `--- a/new.py` / `+++ b/new.py` / `@@ -0,0 +1,2 @@` cho file chưa có | Từ chối, nhưng chỉ bảo viết thêm "dòng đã có trong file" | Thêm một câu: file chưa có thì viết `*** Add File: new.py`, mọi dòng có `+` |

- **Đổi tên trùng chính file đó.** Upstream làm một lần đổi tên bằng hai bước "ghi file đích, rồi
  xoá file nguồn"; khi đích và nguồn là một file thì bước hai xoá cái bước một vừa ghi.
  `real_move` trong `apply-patch/src/hcodex_same_file.rs` xét hai trường hợp: cùng một cách viết
  sau khi bỏ `.` và `..` thì không phải đổi tên, sửa tại chỗ; khác cách viết mà `canonicalize` ra
  cùng một file (khác hoa thường, hoặc đích là symlink trỏ về nguồn) thì từ chối. Không tự đổi tên
  hộ: lớp file system của upstream không có lệnh rename, còn hai bước kia xếp theo thứ tự nào cũng
  có lúc file không tồn tại. Hàm được gọi ở cả bước kiểm (`hcodex_verify_as_written`) lẫn bước ghi
  (`apply_hunks_to_files`), nên patch bị từ chối trước khi file nào của nó bị đụng tới.
- **Hunk ngược thứ tự.** Cách đọc lần hai của `hcodex_relax.rs` (cắt một hunk thành nhiều mảnh khi
  nó liệt kê các chỗ sửa nằm xa nhau) chỉ tìm từ hunk trước trở xuống. Giờ một hunk mà cả khối của
  nó có trong file, chỉ là nằm phía trên, thì không bị cắt: đó là sai thứ tự, và lỗi của patch như
  đã viết đã có sẵn gợi ý xếp lại.
- **Bộ chuyển unified diff** (`core/src/tools/apply_patch_compat.rs`): dấu ``` đóng khối chỉ là một
  dòng đứng riêng mà sau nó không còn dòng nào của patch (`closing_fence`), không phải dấu ``` cuối
  cùng tìm được; hai cách viết một đường dẫn là sửa chứ không phải đổi tên (`is_one_spelling`);
  dòng `diff --git` cho header khi không có cặp `---` / `+++` (`git_pair`); dòng không có `+` nằm
  giữa các dòng của file mới được giữ lại để parser từ chối (`new_file_goes_on`).
- Parser từ chối dòng đó bằng câu `'B = 2' is not a valid hunk header. Valid hunk headers: ...`,
  không nhắc tới file lẫn dấu `+`. `unprefixed_new_line_message` thay bằng: ``under `*** Add File:
  conf.py` the line `B = 2` does not start with `+` `` kèm cách viết đúng. Móc ở
  `environments_for_input` của handler, nơi patch được parse lần đầu.
- Dấu ``` không nhận ra được thì để nguyên trong patch cho parser từ chối. Mất một lượt gửi lại,
  không mất nội dung.
- **Chưa làm:** file có BOM UTF-8 vẫn bị từ chối với "this line is not in the file" (từ chối an toàn,
  muốn sửa phải móc vào phần đọc file của upstream). **Chưa kiểm:** ca đổi hoa thường trên macOS
  (dựa vào việc `canonicalize` trả tên thật trên đĩa; trên Windows đã chạy, trên macOS chưa), và
  chưa đo bằng model thật.

Code: `apply-patch/src/hcodex_same_file.rs` cùng hai đoạn móc trong `apply-patch/src/lib.rs` và
`invocation.rs`; `apply-patch/src/hcodex_relax.rs`; `core/src/tools/apply_patch_compat.rs` và một
đoạn móc trong `core/src/tools/handlers/apply_patch.rs`. Test:
`hcodex_same_file_hcodex_tests.rs`, `hcodex_relax_hcodex_tests.rs`, `apply_patch_compat_tests.rs`,
suite `RQ33`–`RQ39`.

## Thử nghiệm: dòng meter sau mỗi bước tool (08/12/2026, tắt mặc định)

Ý lấy từ [microsoft/FreeHand](https://github.com/microsoft/FreeHand): cho model biết context đã
dùng bao nhiêu và turn chạy được bao lâu, để nó tự liệu (đọc ít lại, tóm tắt trước khi bị
compact). FreeHand tự nhận là thua harness chính hãng với model yếu, nên đây là phép thử, không
phải mặc định.

| Việc | Ở đâu |
|---|---|
| Cờ `hcodex_turn_meter` (`Stage::UnderDevelopment`, tắt mặc định, chỉ provider không phải OpenAI). Bật: `[features] hcodex_turn_meter = true` trong `config.toml` | `features/src/lib.rs` |
| Sau mỗi sampling request có tool call, ghi một developer message sau output của tool: `[hcodex meter] step 7 \| context 41,200 tokens used, 86,800 left \| 6.4 min elapsed`. `left` là phần còn lại trước khi compact hoặc đầy cửa sổ; không có giới hạn thì bỏ. Bước sắp compact thì không ghi. Không có số tiền (qua gateway thuê bao thì giá theo token vô nghĩa) | `core/src/session/hcodex_meter.rs`; `turn.rs` chỉ có dòng khởi tạo, dòng gọi và dòng `mod` |

Dòng chỉ được nối vào cuối history nên không phá prompt cache; mỗi bước tốn khoảng 25 token.
Test: `RQ20` (bật: request sau mỗi bước có thêm đúng một dòng, nằm ngay sau output của tool),
`RQ21` (mặc định không có dòng nào), unit test `hcodex_meter_tests.rs` (đã thêm `hcodex_meter`
vào bộ lọc `--lib` trong `scripts/harness-unit-groups.txt`).

**Đo trên máy Mac, `hibox:deepseek-3.2`, 4 task × 4 lần, timeout 300 s:**

| Cấu hình | Pass | Token / attempt | Giây | Tool call | Nudge (tổng) | Ghi chú |
|---|---|---|---|---|---|---|
| hiện tại, lần 1 | 8/16 | 490 k | 136 | 8.3 | 31 | bản cài 07/12 |
| hiện tại, lần 2 | 7/16 | 499 k | 125 | 8.2 | 29 | bản build có meter, cờ tắt |
| `features.token_budget.enabled = true` (của upstream) | 9/16 | 580 k | 153 | 9.0 | 43 | model không gọi `get_context_remaining` / `new_context` lần nào |
| `hcodex_turn_meter = true` | 8/16 | 515 k | 126 | 7.6 | 44 | 121 dòng meter được gửi; không reply nào nhắc tới nó |

Kết luận: **không thấy khác biệt**. Hai lần chạy cùng một cấu hình đã lệch nhau 8/16 và 7/16,
và lưới kết quả theo task đổi chỗ gần hết, nên 9/16 hay 8/16 đều nằm trong nhiễu. Bench này
cũng không tạo được tình huống mà meter có thể giúp: hcodex coi cửa sổ của `deepseek-3.2` là
1 triệu token (lúc đó ghi là số provider báo; kiểm lại 31/12/2026 thì provider không báo kích thước cho model này, 1 triệu là mức mặc định cũ của hcodex), còn context cuối mỗi attempt chỉ 46–54 k, tức chưa tới 6%.
Chưa đo trường hợp context căng (phiên dài, sát ngưỡng compact). Cờ để tắt; nếu tới lần sync
sau vẫn không dùng thì gỡ ba chỗ trong `turn.rs` và mục trong `features/src/lib.rs`.

Upstream đang làm cùng hướng, đều tắt mặc định: `features.token_budget` (tool
`get_context_remaining`, `new_context`, một lời nhắc khi còn dưới ngưỡng) và
`features.current_time_reminder`. Khi chúng ổn thì dùng của upstream thay cho cờ này.

Những thứ lộ ra khi đo, không liên quan meter:

- **`-c` không nhận key mới.** Từ bản sync 04/12, upstream khoá `-c/--config` ở danh sách key cũ
  (`utils/cli/src/legacy_fields.rs`): `-c features.hcodex_turn_meter=true` hay
  `-c features.hcodex_unfinished_turn_nudge=false` bị từ chối với "unknown configuration field".
  Các cờ của hcodex chỉ đặt được trong `config.toml`.
- **Bench chưa từng chạy được trên macOS/Linux**: `run.py` truyền `-a never`, `hcodex exec` không
  có cờ đó, mọi attempt chết ở 0 giây. Đã đổi thành `-c approval_policy="never"`. `run.py` có thêm
  `--config KEY=VALUE` và `--label`; muốn bật một cờ mới cho bench thì trỏ `CODEX_HOME` sang một
  home thứ hai (xem `scripts/harness-bench/README.md`).
- **deepseek-3.2 trên máy Mac chỉ qua khoảng một nửa** (15/32 ở hai lần đối chứng; báo cáo 06/12
  trên Windows là 3/4 với 1 lần mỗi task). Lý do rớt chủ yếu vẫn là dừng giữa việc dù đã được
  nhắc: trung bình gần 2 nudge mỗi attempt.
- **Patch không có dòng `+`/`-` vẫn được báo "Success"**: deepseek gửi `*** Update File` với cả
  thân hàm viết lại làm dòng ngữ cảnh; `apply_patch` khớp ngữ cảnh, không đổi gì và trả
  "Success. Updated the following files". Model tin là đã sửa, hoặc gửi lại y nguyên. Thấy 6 lần
  trong 64 attempt. **Đã sửa 09/12/2026**, xem ngay dưới.

### Patch không đổi dòng nào thì báo lỗi, không báo "Success" (09/12/2026)

| Việc | Ở đâu |
|---|---|
| Patch có hunk `*** Update File` (không kèm `*** Move to`) mà mọi chunk đều giữ nguyên dòng (chỉ có dòng ngữ cảnh, hoặc dòng `-` và `+` giống hệt nhau) bị từ chối cả patch, trước khi kiểm ngữ cảnh. Model nhận: `apply_patch applied nothing: the Update hunk for \`pricing.py\` changes no line. Lines without a \`-\` or \`+\` prefix are context … To change a line, write the old line with \`-\` and the new line with \`+\`:` kèm một patch mẫu ba dòng | `unchanged_update_message` trong `core/src/tools/apply_patch_compat.rs`; móc 6 dòng ở đầu `handle_call` của `core/src/tools/handlers/apply_patch.rs` (file upstream mới bị đụng) |

Áp dụng cho mọi provider: một patch không đổi gì mà báo thành công thì sai với model nào cũng
vậy. Đổi tên file không sửa nội dung (`*** Move to`) vẫn qua. Chưa phủ đường `apply_patch` gọi
qua shell (heredoc trong `exec_command`). Test: `RQ22` (patch chỉ có ngữ cảnh → lỗi, file giữ
nguyên, patch đúng sau đó được áp), 3 unit test trong `apply_patch_compat_tests.rs`.

Đo lại `hibox:deepseek-3.2`, 4 task × 4 lần trên bản đã sửa: 12/16, không còn patch rỗng nào
được báo "Success" (trước là 6 trong 64 attempt). Lỗi mới xuất hiện 3 lần trong 2 attempt: một
attempt gửi lại patch rỗng lần nữa rồi viết đúng `-`/`+` và qua; attempt kia cũng viết đúng
`-`/`+` nhưng dưới dạng text, không gọi tool, nên rớt. 12/16 so với 7–8/16 hôm trước **không
quy được cho bản sửa này**: nó chỉ chạm 2 trong 16 attempt, phần còn lại là dao động giữa các
lần chạy.

## Bộ unit test đầy đủ, và lỗi prompt 130 ký tự trên Windows (10–12/12/2026)

Hướng dẫn cho người mới (cài, dùng, sửa, test): [HCODEX-DEV.md](HCODEX-DEV.md).

Một lệnh chạy mọi unit test: `scripts/harness-unit.sh [py|app|rust]`. Nhóm `cargo test` của
harness chỉ còn khai báo ở một chỗ, `scripts/harness-unit-groups.txt`; CI và cổng của
`sync-upstream.sh` đọc file đó. CI có thêm job "Unit tests without a build" (Python,
installer, app) chạy trong vài chục giây.

| Lớp | Thêm gì |
|---|---|
| Rust lõi | router (freeform gọi như function, tên phẳng), text của turn (marker tool-call, tag reasoning, câu báo việc, nudge), retry (backoff, dòng trạng thái, 429), sửa envelope patch, flatten, provider (`local-proxy`, cờ dialect, `retry_429`), catalog proxy và prompt, `model_overrides.toml`, cờ tính năng |
| Rust TUI | glob của `/model`, phân tích `/provider`, id và URL của provider, nhãn thời gian và glance của khối sub-agents, glyph của picker, key không lộ trong `Debug`, tên `hcodex` |
| App | vitest, 379 test trên `src/lib` và hàm thuần của component, chạy cả hai nền tảng bằng cách giả `navigator` |
| Python | `BN` chấm điểm bench và từng `check.py`, `HL` thư viện test và MockProvider, `IN` installer chạy thật với một release giả trên 127.0.0.1 |

Lỗi tìm được khi viết test (đều đã sửa, đều có test khóa lại):

| Lỗi | Ở đâu | Hậu quả |
|---|---|---|
| **Prompt nền còn 130 ký tự trên Windows.** Checkout Windows (`core.autocrlf`, cả runner của GitHub) nhúng `models-manager/prompt.md` với CRLF; hàm thay câu mở đầu tìm `\n\n`, không thấy, coi cả prompt là "câu mở đầu" và thay bằng một câu | `model-provider/src/local_proxy_models.rs` (`normalize_proxy_model_instructions`) | Mọi model trên hcodex.exe 0.1.5/0.1.6 chạy không có ~21.000 ký tự hướng dẫn nền. Mac không dính. **Số bench đo trên máy bàn ngày 05–06/12 là đo với prompt cụt**, phải đo lại |
| Câu "Codex refers to… built by OpenAI" còn sót trong prompt sau khi đã thay câu mở đầu | cùng hàm | Prompt "trung lập" vẫn nhắc tên hãng khác |
| Glob `*-sol` không khớp `gpt-sol-6-sol` (tìm hậu tố từ trái) | `tui/src/chatwidget/provider_models.rs` | Bộ lọc `/model` bỏ sót model |
| `http://a` bị từ chối (so độ dài với `https://`) | `tui/src/bottom_pane/provider_setup_view.rs` | Không thêm được provider có URL ngắn |
| `/provider use groq https://…` chuyển sang model tên là cái URL | `tui/src/chatwidget/provider_setup.rs` | Lượt sau lỗi "unknown model" khó hiểu |
| `["text","image","text"]` giữ ba modality (`dedup` chỉ bỏ phần tử kề nhau) | `local_proxy_models.rs` | Danh sách modality lặp |
| "Let me know if you need more:" bị coi là câu báo việc | `core/src/session/turn.rs` | Nudge thừa |
| Regex `HTTP 5\\d\\d` trong bench không bao giờ khớp `HTTP 503` | `scripts/harness-bench/run.py`, `compare.py` | Lỗi 4xx/5xx của provider bị tính là model rớt |
| App: lệnh qua Git Bash hiện cả wrapper, tên file từ đường dẫn `C:\…`, che email `a@b.co`, `## Using C#` mất dấu `#` | `hcodex-app/src/lib/*.ts`, `Markdown.tsx` | Hiển thị sai trên Windows |

Chặn lỗi CRLF ở ba tầng: hàm chuẩn hoá về LF trước khi tìm đoạn; `.gitattributes` ép
`* text=auto eol=lf` (cây cũ cần `git rm --cached -r -q . && git reset --hard -q` một lần, trên cây đã commit hết); test `RQ23` trong suite
đòi prompt nền dài hơn 5.000 ký tự, không có `\r`, chạy trên đúng binary Windows trước khi
phát hành. Thêm cho model yếu: tham số của `apply_patch` đặt tên khác `input` (`patch`,
`content`) vẫn được nhận khi nó là trường chuỗi duy nhất.

## So harness với harness, và `apply_patch` hiểu `@@` là nhãn (20/12/2026)

`scripts/harness-bench/cross.py` giữ model, đổi harness: hcodex, codex upstream, opencode và
Claude Code chạy cùng bài, cùng model, mỗi cái từ một home trống, mọi request đi qua
`wire.py` (cổng chuyển tiếp đếm request, token, cache, kích thước request ngay trên đường
truyền). Lần đo đầu (140 lượt, 3 model, 7 bài): hcodex 36/42, codex 0.121.0 32/42, opencode
28/42. Số liệu, nguyên nhân từng lượt trượt và giới hạn của phép đo:
[REPORT-2026-12-20-cross.md](scripts/harness-bench/REPORT-2026-12-20-cross.md).

Chỗ hcodex thua rõ nhất trong lần đo đó là `apply_patch` với model Claude: một lượt gửi 5 patch
hỏng liên tiếp, 16 request / 438k token cho bài mà codex xong trong 6 request / 154k. Đọc lại
đúng các patch đó trên đường truyền thì có ba chuyện, đã sửa trong `codex-rs/apply-patch`:

| Model viết | Trước | Giờ | Ở đâu |
|---|---|---|---|
| `@@ def f():` rồi `-def f():`: tiêu đề lặp lại chính dòng bị sửa | "Failed to find expected lines" (grammar tìm dòng `-` *bên dưới* tiêu đề) | Không thấy bên dưới thì tìm ở dòng tiêu đề và phía trên nó, từ chỗ hunk trước kết thúc | `hcodex_locate.rs` (`at_or_above_context`), móc trong `file_update.rs` |
| `@@ def quote():` rồi `-from x import y`: tiêu đề là tên hàm, dòng sửa nằm trên hàm | như trên | như trên | như trên |
| Một hunk liệt kê hai cặp `-`/`+` mà trong file có dòng khác nằm giữa | "Failed to find expected lines" | Patch được đọc lần hai, mỗi cặp là một hunk (chèn `@@` trước dòng `-` đứng ngay sau dòng `+`) | `hcodex_relax.rs` (`split_change_groups`), móc trong `verify_apply_patch_args` của `invocation.rs` |

Cả hai chỉ chạy **sau khi** cách đọc của grammar đã thất bại, nên patch nào trước đây áp được
thì giờ áp y như cũ (có test giữ điều đó). Chỗ khớp phía trên tiêu đề phải là duy nhất: có hai
chỗ thì vẫn là lỗi, không đoán.

Lỗi trả về model giờ có thêm một dòng `hint:` nói nguyên nhân (`explain_miss`): dòng nào không
có trong file kèm dòng gần giống nhất và số dòng của nó; hoặc các dòng đều có nhưng không liền
nhau; hoặc cả khối nằm phía trên chỗ hunk bắt đầu tìm. Trước đó model chỉ nhận lại chính các
dòng nó viết, nên đi kiểm CRLF và từng byte của file.

File upstream bị đụng: `file_update.rs` (+15 dòng), `invocation.rs` (+20), `lib.rs` (+2), và
hai chuỗi mong đợi trong `tests/suite/tool.rs` (test đó ghim nguyên văn lỗi; nó không được biên
dịch trên Windows nên `hcodex_locate_hcodex_tests.rs` kiểm lại cùng hai patch ở mọi nền).
Nhóm test: `-p codex-apply-patch` trong `scripts/harness-unit-groups.txt`.

Chưa sửa: patch của deepseek áp được nhưng thụt lề lệch một khoảng trắng (`IndentationError`).
Bộ đếm nudge 5 lần cho cả lượt không reset sau tool call thành công đã sửa ngày 25/12/2026, xem
"Ngân sách nudge" ở trên.

### Đo lại sau khi sửa, và tiêu đề `@@` chỉ là đầu dòng (24/12/2026)

Cùng bài, cùng model (claude-haiku-5-5), 4 lượt mỗi bên: bản cài 0.1.7 (chưa có bản sửa) và
bản release dựng từ `0362d593d6` (đã port lên upstream `11be221f5a`, có bản sửa).

| `thread-a-parameter` | 0.1.7 | Có bản sửa |
|---|---|---|
| Đạt | 4/4 | 4/4 |
| Request mỗi lượt | 7,75 (6–9) | 6,0 (5, 5, 5, 9) |
| Input token mỗi lượt | 189k | 117k |
| Lần `apply_patch` bị từ chối | 6, lượt nào cũng có | 0 |

Hai bản khác nhau cả một lần port nên con số request không tách riêng được phần của
`apply_patch`. Cái tách được là phát lại patch: bốn patch của bốn lượt "có bản sửa" đem áp
bằng binary 0.1.7 lên bản sao sạch của bài thì cả bốn bị từ chối ("Failed to find expected
lines"), binary mới áp được cả bốn. Ngược lại, sáu patch 0.1.7 từng từ chối thì binary mới áp
được năm. `edit-in-large-file` không có lần từ chối nào ở cả hai bên (4,5 và 5,75 request; lượt
dài hơn là model tự chạy lại test và `git diff`).

Patch thứ sáu là một kiểu chưa gặp ở lần đo đầu: tiêu đề chỉ là phần đầu của dòng, như hunk
header của `git diff`. `@@ def format_price(` cho dòng `def format_price(cents: int) -> str:`,
`@@ def summary(self)` cho `    def summary(self) -> str:`. Grammar đòi tiêu đề bằng cả dòng
nên trả "Failed to find context". Giờ, khi không dòng nào bằng tiêu đề, `context_by_part`
(`hcodex_locate.rs`) nhận dòng **duy nhất** bắt đầu bằng đoạn đó, không có thì dòng duy nhất
chứa nó; hai dòng trở lên vẫn là lỗi. Lỗi "Failed to find context" cũng có dòng `hint:`
(`explain_context_miss`): mấy dòng cùng có đoạn đó và số dòng của chúng, hoặc dòng có nó nằm
phía trên chỗ hunk bắt đầu tìm, hoặc không dòng nào có kèm dòng gần giống nhất. Thêm 8 dòng
trong `file_update.rs`, 5 test (trong đó có đúng hai hunk của patch kia).

Kiểu này **chưa đo bằng bench**: cần dựng lại bản release. Test `-p codex-apply-patch` trên cây
đã port: 83 đạt. Bộ `code_mode` của codex-core không chạy được trên máy Windows này khi gọi
thẳng binary test, vì thiếu `codex-code-mode-host.exe`.

## Unit test cho cả giao diện app, phần Rust của app, plugin và skill (19/12/2026)

Trước đợt này test của app chỉ phủ `src/lib` và hàm thuần; component, store, transport, phần
Rust của Tauri, plugin và phần lớn hành vi của skill chưa có test nào. Giờ mỗi phần có một lớp:

| Phần | Test ở đâu | Số test | Chạy bằng |
|---|---|---|---|
| Component của app (19 file, mỗi component một file) | `hcodex-app/tests/<Component>.ui.test.tsx`, jsdom + Testing Library | 1428 | `scripts/harness-unit.sh app` |
| Thư viện của app: client JSON-RPC, hai transport, git, store nhận notification | `tests/rpc.test.ts`, `transport.test.ts`, `git.test.ts`, `store-wiring.test.tsx` | 125 | như trên |
| Phần Rust của app (Tauri) | `hcodex-app/src-tauri/src/tests.rs` | 34 | `scripts/harness-unit.sh desktop` |
| Plugin: marketplace, cài, skill và MCP của plugin, duyệt hook | `scripts/harness-tests/test_plugins.py`, mã `PL01`–`PL20` | 20 | `scripts/harness-test.sh -k PL-` |
| Skill: front matter, trùng tên, lồng thư mục, tắt trong config, `skills/list` | `test_skills.py`, thêm `SK10`–`SK18` | 9 | `-k SK` |
| Kiểm tra nguồn: URL kiểm bản mới, mọi file test harness đều được một nhóm chạy | `test_scripts.py`, `SC12`, `SC13` | 2 | `-k SC` |
| TUI: `/model` gộp provider khác (danh sách, hàng, lọc, Enter đổi provider) | `tui/src/chatwidget/tests/provider_models_hcodex_tests.rs` | 27 | `scripts/harness-unit.sh rust` |
| Config: provider và model mặc định, `[tui] model_picker_*`, khoá plugin cache | `core/src/config/config_hcodex_tests.rs` | +7 | như trên |

Cả app: 391 → 1944 test (38 file), chạy dưới một phút. Lớp `desktop` không nằm trong lượt mặc
định của `harness-unit.sh` vì nó biên dịch Tauri (trên Linux cần gói WebKitGTK).

Test component chỉ có giá trị nếu nó bắt được lỗi, nên đã thử: cấy 12 lỗi hành vi vào 12
component (đổi điều kiện, bỏ một lệnh gọi, đảo thứ tự), chạy lại, cả 12 đều làm test đỏ; sau đó
trả nguồn về nguyên trạng.

Thay đổi hành vi duy nhất của đợt này nằm ở `hcodex-app/src-tauri/src/lib.rs`: các quyết định
(chọn binary, chọn home, thư mục làm việc, chuyển từng dòng của app-server) tách thành hàm nhận
tham số để test được, và vòng đọc stdout/stderr đọc theo byte. Trước đó một dòng không phải
UTF-8 trong output của app-server làm vòng đọc dừng hẳn: app im lặng cho tới khi mở lại.

Một lỗi suite tìm ra từ 18/12 đã sửa trong đợt này: trên Windows, bộ nạp skill (và danh sách
skill tin cậy của guardian) lấy home từ `dirs::home_dir()`, hàm này hỏi hệ thống và bỏ qua
`USERPROFILE`. Hậu quả: skill thật trong `~/.agents/skills` của máy lọt vào mọi request mà
suite gửi mock provider, và một script đặt `USERPROFILE` không đổi được home. Giờ cả hai đi
qua `codex_utils_home_dir::user_home_dir()` (`utils/home-dir/src/hcodex_user_home.rs`):
`USERPROFILE` thắng khi nó được đặt. `SK08`, `SK09` hết là known gap.

Những chỗ test chỉ ra mà **chưa sửa** (sửa là đổi hành vi, để quyết từng cái):

| Ở đâu | Chuyện gì |
|---|---|
| Hook của plugin trên Windows | Lệnh hook chạy trong PowerShell, nên `"đường dẫn" "script"` kiểu sh thoát mã 1; phải viết `& "…" "…"` |

`app-server/src/config_manager_hcodex_tests.rs` từng không nhóm nào chạy; đã có nhóm, và `SC13` giữ
cho chuyện này không lặp lại. Mười một dòng về app từng nằm trong bảng này đã sửa ngày 25/12/2026, xem mục ngay dưới.

Dòng `hcodex --help` in "Codex CLI" và `Usage: codex` cũng đã sửa ngày 25/12/2026:

| Việc | Ở đâu |
|---|---|
| Đổi tên cây lệnh **sau khi** clap derive dựng xong, một lời gọi ở chỗ parse: mô tả gốc thành "hcodex: a code-agent harness (a fork of the OpenAI Codex CLI)", mọi `Usage:` ở mọi cấp thành `hcodex …` | `utils/cli/src/hcodex_help.rs`: `hcodex_brand`; gọi trong `cli/src/config_override_args.rs` |
| Usage viết tay của upstream (`override_usage = "codex mcp add …"`) cũng đổi. clap không có getter cho usage viết tay, nên một bản sao của cây được đặt tên dò `hcodex-usage-probe` rồi build: usage nào **không** mang tên dò là usage viết tay | `usages_written_by_hand` |
| Shell completion sinh ra cho `hcodex`, không phải `codex` | `cli/src/main.rs`: `print_completion` |

Không sửa dòng upstream nào có `bin_name = "codex …"` (hơn chục dòng, lần sync nào cũng có thể
dịch chỗ). Chỉ từ đầu tiên đúng bằng `codex` mới là tên lệnh: `codex-exec-server` là chương trình
khác, `--codex-home` là một option. Giữ nguyên: `hcodex --version` vẫn in `codex-cli …` (installer
đọc dòng đó), và phần mô tả của từng option vẫn là chữ upstream (còn nhắc `~/.codex/config.toml`).

Test: `hcodex_help_tests.rs` (11 test, nhóm `-p codex-utils-cli -- hcodex_help`), suite `ID09`
(help gốc), `ID10` (lỗi sai tham số chỉ về `hcodex`), `ID11` (đi hết mọi subcommand liệt kê dưới
`Commands:`, đệ quy, dòng `Usage:` nào cũng phải mở đầu bằng `hcodex`). Chạy trên binary release
26/12/2026: `ID10`, `ID11` qua ngay; `ID09` đỏ vì chính test cấm chữ "Codex CLI" ở mọi nơi, trong
khi dòng mô tả cố ý ghi "a fork of the OpenAI Codex CLI". Test được sửa cho đúng ý: help mở đầu
bằng `hcodex` và không còn dòng "Codex CLI" đứng riêng; chạy lại thì qua.

### Sửa các lỗi của app mà test đã chỉ ra (25/12/2026)

Toàn lỗi hành vi, không đổi bố cục hay thêm thành phần giao diện nào.

| Chuyện gì | Giờ thế nào | Ở đâu |
|---|---|---|
| Mở một session thất bại vẫn đổi workspace và đóng các file đang mở | Chỉ đổi workspace sau khi `thread/resume` trả về; thất bại thì workspace, file và session đang mở giữ nguyên | `App.tsx` (`openSession`) |
| Lỗi ở chân sidebar đè lên dòng `pid …` và không bao giờ mất | Lỗi nằm ở state riêng (`notice`), hiện thay dòng `pid` cho tới việc kế tiếp: mở session khác, New session, đổi Chat/Code, đổi workspace | `App.tsx` |
| Phím tắt đổi pane đòi ⌘, bàn phím Windows không có | Trên Windows phím bổ trợ là Ctrl (`Ctrl+Shift+D/B/F/T`, `Ctrl+J`); trên Mac vẫn chỉ ⌘ để Ctrl+J, Ctrl+D về tay shell. Menu "+" ghi phím theo nền đang chạy | `lib/panes.ts` (`paneForKey`, `paneKeys`), `App.tsx`, `RightPane.tsx` |
| Gửi thất bại thì mất chữ vừa gõ | Chữ quay lại ô chat ở cả ba đường thất bại (`thread/start`, `thread/fork`, `turn/start`), trừ khi đã gõ thứ khác trong lúc chờ. `sendTurn` giờ trả `false` khi server không nhận turn | `ChatPane.tsx`, `lib/store.ts` |
| Bản nháp và lỗi gửi lọt sang session khác | Mỗi session một bản nháp và một lỗi gửi, khoá theo `chế độ:thread`; session chưa có thread khoá theo chế độ. Thread do tin đầu tiên tạo ra mang theo phần gõ thêm trong lúc nó được tạo | `ChatPane.tsx` |
| Yêu cầu duyệt từ thread app chưa được báo thì không hiện ở đâu, turn treo | Hiện trong session đang mở; khi thread đó được báo là của session khác thì thôi hiện ở đây | `lib/store.ts` (`useApprovals`) |
| `giá_trị_ô` in nghiêng chữ `trị` | Ký tự "thuộc về từ" quanh `_` là mọi chữ cái, chữ số và dấu kết hợp Unicode, không chỉ ASCII | `Markdown.tsx` (regex `INLINE`, cờ `u`) |
| Skill hỏng và marketplace hỏng biến mất khỏi trang, trang ghi "No skills found" | `errors` của `skills/list` và `marketplaceLoadErrors` của `plugin/list` hiện thành nhóm riêng: đường dẫn và lý do | `Pages.tsx` (`Problems`) |
| Ctrl+S không ăn khi bật Caps Lock; "Save failed" bị timer của lần lưu trước xoá | So phím không phân biệt hoa thường; mỗi lần lưu huỷ timer cũ. Gợi ý ghi `Ctrl+S` trên Windows | `Editor.tsx` |
| Xoá trắng ô Priority thì gửi `0`; priority bị proxy từ chối vẫn nằm trong ô | Ô trống không gửi gì và hiện lại số cũ; bị từ chối thì ô về số của proxy | `FuseboxAccounts.tsx` |
| Patch của turn ghi đường dẫn `C:\…` thì bị nối vào sau workspace | Đường dẫn tuyệt đối kiểu Windows được nhận ra; nằm trong workspace thì viết lại đúng kiểu cây file viết (`C:\work/src/a.ts`) để hai bên so khớp; file ngoài workspace không đánh dấu thư mục nào | `lib/fs.ts` (`isAbsolute`, `resolveIn`, `dirname`), `RightPane.tsx` |

Test: 63 ca mới, cả app 1944 → 2007 (`scripts/harness-unit.sh app`), `tsc` của nguồn và của test đều sạch. Đã thử ngược: rút các bản sửa khỏi `src/` thì 54 ca mới đỏ; 9 ca còn lại là ca giữ hành vi cũ (gõ `0` vẫn lưu `0`, in nghiêng `_nhấn mạnh_` vẫn chạy…). Lần thử ngược đầu cho thấy ba ca Markdown không tái hiện được lỗi (chuỗi mẫu chỉ có dấu ở một phía của cặp `_`); đã đổi chuỗi mẫu rồi mới tính. Thử tay trên app chạy trong trình duyệt (Windows): nháp ở Code không sang Chat và còn nguyên khi quay lại; menu "+" ghi `Ctrl+Shift+D`, `Ctrl+J` và các phím đó đổi pane.

Chưa thử: trong cửa sổ Tauri thật, và các đường thất bại (gửi lỗi, mở session lỗi) trên server thật; chúng chỉ được phủ bằng test với server giả.

### Tab Agents và popover Context (25/12/2026)

Chốt với user trước khi làm: sub-agent phải **xem được và nhắn được**; một tab Agents duy nhất
(danh sách + luồng của agent đang chọn); cây agent chuyển hẳn vào tab đó, pane Tasks giữ nguyên.

**Tab Agents** (`src/components/AgentsPane.tsx`, kind `agents` trong `lib/panes.ts`):

| Phần | Cách làm |
|---|---|
| Danh sách chỉ gồm sub-agent (Main đã ở cột giữa), thụt theo độ sâu, kèm trạng thái · model · thời gian và việc đang làm | `useAgentRows(rootId)`, bỏ dòng `depth 0` |
| Chọn một agent thì bên cạnh (khung rộng từ 560px) hoặc bên dưới (khung hẹp) hiện luồng của nó, cùng thành phần `Transcript` với cột giữa | container query trên `.agents-pane`; hướng xếp đặt ở `.agents-split` bên trong, vì một container không tự đổi kiểu của chính nó |
| Ô nhắn cho agent đang chọn | `messageAgent(threadId, text)` trong `lib/store.ts`, xem bảng dưới |
| Nút Stop khi agent đang chạy **hoặc đang chờ duyệt lệnh** | `interrupt(threadId)` |
| Tab tự được thêm (nằm sau tab đang xem, không giật tab) khi phiên Code có sub-agent đầu tiên; `⇧⌘A` / `Ctrl+Shift+A` mở nó; bấm dòng "Sub-agent started" ở cột giữa mở đúng agent đó | `App.tsx`: `addPane`, `showAgents`, `openAgent` |
| Ở chế độ Chat (không có tab) cột phải hiện luôn Agents | `RightPane.tsx` |

Bỏ đi: thành phần `AgentTree` dưới đáy cột phải, và chế độ "xem một sub-agent ở cột giữa" (cột
giữa giờ luôn là Main, nên ô nhập ở đó không bao giờ bị khoá).

Nhắn cho sub-agent đi đường nào là do app-server quyết, không phải app:

| Agent | Gửi bằng | Agent nhận khi nào |
|---|---|---|
| Thread nhận input trực tiếp (`Thread.canAcceptDirectInput`; thiếu field thì đoán: không phải con có `path`) | đang chạy: `turn/steer`; đang nghỉ: `turn/start` | ngay |
| Sub-agent của multi-agent v2 (cha điều khiển nó) | `thread/inject_items` với một item `agent_message` từ `/root` tới `path` của agent | đang chạy: ở **bước kế** của nó; đang nghỉ: khi Main đánh thức nó lần tới |
| Agent đã đóng hoặc không còn nạp | không gửi; ô nhập khoá kèm lý do | — |

`turn/start` và `turn/steer` thẳng vào một sub-agent v2 bị app-server từ chối ("direct app-server
input is not allowed for multi-agent v2 sub-agents"), nên thư là đường duy nhất. Thư chỉ **xếp
hàng**: nó không tự đánh thức một agent đang nghỉ (muốn vậy phải sửa lõi). Vì thế ô nhập ghi rõ
dưới nó thư sẽ được đọc lúc nào, và thư đã gửi hiện trong luồng với chú thích "Sent as mail". Gửi
thất bại thì chữ quay lại ô nhập kèm lý do của server. Bản nháp và thư giữ riêng cho từng agent.

`interrupt` trước đây gửi thiếu `turnId` (app-server đòi có; chuỗi rỗng nghĩa là "ngắt lượt đang
khởi động"). Giờ gửi `turnId` của lượt đang chạy, hoặc `""` khi `turn/start` chưa trả về.

**Popover Context** (`src/components/ContextMeter.tsx`): dòng "31k tokens · 3%" dưới ô nhập giờ
là một nút. Bấm mở bảng: đã dùng / cửa sổ, còn trống, "Last request" (input, từ cache, ghi cache,
output, reasoning) và "Whole session", cùng nút **Compact now** (`thread/compact/start`, khoá khi
đang chạy). App-server chỉ báo tổng (`thread/tokenUsage/updated`), **không** tách theo tool, file
hay prompt, và popover ghi đúng câu đó thay vì bịa ra một phép chia.

Test: `tests/AgentsPane.ui.test.tsx` (32 ca), `messageAgent` / `interrupt` / `compactThread` trong
`tests/store-wiring.test.tsx`, 11 ca popover trong `tests/ChatPane.ui.test.tsx`.

Thử trên app chạy trong trình duyệt với app-server thật (Windows, Main `deepseek-3.2` qua hibox,
sub-agent `claude-sonnet-5-5`, binary 24/12):

- Popover hiện đúng số thật: `31,394 of 950,000 tokens`, `3% used · 918,606 free`.
- Sub-agent đầu tiên xuất hiện thì tab Agents tự có, tab đang xem (Files) không đổi.
- Thư gửi lúc sub-agent đang chạy lệnh được nó đọc ở bước kế: báo cáo của nó kết thúc bằng đúng
  từ được dặn trong thư.
- Lần chạy thật bắt được ba lỗi test jsdom không thấy, đã sửa cả ba: ở khung hẹp danh sách chiếm
  hết bề ngang và luồng của agent bị ép về 0px (sửa bằng `.agents-split`); agent đang chờ duyệt
  lệnh không có nút Stop; lệnh của một sub-agent bị cha ngắt ghi "running…" và đếm giờ mãi, vì
  lệnh bị ngắt không nhận `item/completed`. Giờ khi một thread về nghỉ (`turn/completed`,
  `thread/status/changed` sang trạng thái không chạy, `thread/closed`) thì mọi item dở của nó
  được đóng (`settleItems` trong `lib/store.ts`): luồng ghi "stopped", pane Tasks thôi coi nó là
  đang chạy. Item giữ nguyên `status` server gửi lần cuối; `item/completed` tới muộn vẫn thắng.

Chưa thử: Stop trên một sub-agent thật (model không chịu sinh thêm agent để thử, xem hai kiểu rớt
ở mục "Ngân sách nudge"); nhắn một agent nhận input trực tiếp; cửa sổ Tauri; bản sửa "stopped"
trên server thật (chỉ có test với server giả). Còn lại sau lần thử: thư đã gửi nằm ở cuối luồng
chứ không đúng chỗ theo thời gian; ô nhập của Main không gửi được khi Main đang chạy (hành vi có
từ trước).

### Trang Providers: thêm, sửa, xoá, đặt mặc định (26/12/2026)

`src/components/ProvidersPage.tsx`, `ProviderEditor.tsx`, `src/lib/providers.ts`. Mọi thay đổi đi
qua app-server (`modelProvider/config/write`, `modelProvider/default/set`, `config/value/write`);
app không tự ghi `config.toml`.

| Việc | Cách làm |
|---|---|
| Thêm / sửa | Tên, base URL (URL có query bị từ chối kèm lý do), key: dán thẳng hoặc tên biến môi trường (tên sai dạng như `9BAD` bị từ chối). Key dán được harness cất ở `<home>/provider-credentials/<id>.token`; `config.toml` chỉ có `auth.command` / `auth.args` |
| Đặt mặc định | Ghi `model_provider`, rồi **chuyển luôn `model`** sang model đầu tiên provider đó liệt kê khi model cũ không có trong danh sách (như `/provider` của TUI). Provider không liệt kê model nào, hoặc không liệt kê được: `model` giữ nguyên và dòng ghi chú nói rõ |
| Picker | Theo mặc định mới khi chưa mở session; đang mở session thì giữ lựa chọn, session mới kế tiếp mới theo; provider bị xoá thì picker rời nó |
| Xoá | Bấm hai lần; key đã cất bị xoá theo |

Lỗi tìm ra khi thử thật và đã sửa: Make default chỉ ghi `model_provider`, nên sau khi nạp lại
picker hiện cặp "model của provider cũ / provider mới" và lượt đầu hỏng vì model không tồn tại.

Thử thật (preview trong trình duyệt, app-server trên một home tạm với hai provider giả; không đụng
`~/.hcodex`): thêm, sửa, dán một key giả (file token đúng nội dung, 0 lần xuất hiện trong
`config.toml` và trong log), một lượt thật qua provider dùng key đã cất trả "pong", đặt mặc định,
xoá; `config.toml` cuối giống hệt bản trước khi thử.

Quan sát, chưa sửa: lần gọi `provider-credential` đầu tiên khi máy đang tải nặng có thể quá 5 giây
(`DEFAULT_PROVIDER_AUTH_TIMEOUT_MS`), provider báo "no models returned" một lần; các lần sau
0,1–0,2 giây.

### Rà app để build và dùng được trên Windows và macOS (26/12/2026)

Rà cả đường đi từ lúc bấm icon tới lúc gõ được câu đầu, trên hai hệ. Lỗi tìm ra và đã sửa:

| Lỗi | Sửa |
|---|---|
| So hai đường dẫn bằng chuỗi. Trên Windows server trả `C:\work\app` còn app ghép bằng `/`: chat hiện trong tab Code như một workspace tên "chat", mở lại cùng thư mục bị coi là workspace khác, editor không nạp lại file đổi trên đĩa | `pathKey` / `samePath` (`src/lib/fs.ts`) |
| Mở từ Dock, Start menu hay shortcut: thư mục khởi động là `/`, thư mục cài app hoặc `System32`, app mở luôn chỗ đó làm workspace và `fs/watch` báo lỗi | `pick_cwd` trả rỗng cho các chỗ đó; app mở workspace lần trước (localStorage `hcodex.workspace`, còn tồn tại mới dùng), không có thì thư mục home |
| Windows: app-server kéo theo một cửa sổ console đen | `CREATE_NO_WINDOW` |
| macOS mở từ Dock: `PATH` trơ trụi (không Homebrew, không `~/.cargo/bin`), MCP server và tool gọi theo tên không chạy | hỏi login shell một lần (`$SHELL -ilc env`, tối đa 3 giây) lấy `PATH`, `LANG`, `LC_*`; shell không trả lời thì chèn các thư mục quen thuộc lên trước |
| Không khởi động được `hcodex`: màn hình lỗi không nói đã tìm ở đâu, không có lối ra | thông báo liệt kê chỗ đã tìm và nhắc `CODEX_BIN`; nút Restart |
| Đóng app: app-server bị kill ngay | đóng stdin, chờ tối đa 1,5 giây, rồi mới kill |
| Server cũ thoát muộn làm app báo "app-server exited" cho server mới | số thế hệ: sự kiện của server cũ bị bỏ |
| `curl.exe -o /dev/null` trên Windows thoát mã 23, tab Browser báo trang không mở được | `NUL` (`nullDevice`) |
| Trang trong webview tự chọn được binary và home khi gọi `start_server` | bỏ hai tham số; chỉ biến môi trường của tiến trình app quyết định |
| Windows: `HOME` (Git Bash đặt) đứng trước `USERPROFILE` | `USERPROFILE` trước |
| Bản release mang theo đường dẫn checkout của máy build làm chỗ tìm binary | chỉ bản debug tìm trong checkout |
| `gen-protocol` xoá `src/protocol` rồi mới sinh: binary hỏng là mất type cũ và build dừng | sinh vào thư mục tạm rồi đổi chỗ; hỏng thì giữ type cũ kèm cảnh báo |
| Git for Windows cài ngoài `C:\Program Files\Git`: Changes và tìm file hỏng, tab Changes lại ghi "Not a git repository" | lúc khởi động tìm `bash.exe` ở 4 chỗ (`locateGitBash`); khi git không hỏi được, tab Changes ghi "Could not read…" kèm nguyên văn lý do (cả "dubious ownership") |
| Cửa sổ co nhỏ tới mức vỡ bố cục | `minWidth` 960, `minHeight` 600 |

Một điều phải biết: type của giao thức sinh từ binary **đang cài**. `~/.hcodex/bin` trên máy bàn
còn 0.1.7 (712 type v2), bản build hiện tại có 754. Nguồn app biên dịch được với cả hai, nhưng
`tsc -p tests` chỉ sạch với type của bản mới: `CODEX_BIN=<bản mới> pnpm gen:protocol`.
App build ra thì chạy được với `hcodex` 0.1.7 đang cài: sinh type của 0.1.7 ra so, mọi request app
gửi đều có ở đó (113/114 method; cái thiếu là `account/organizationMessages/dismiss`, app không
gọi), ba type của trang Providers giống hệt. Binary cũ chỉ thiếu phần harness mới sửa.

Chưa làm: CSP của webview (`csp: null`), icon riêng (bundle còn icon mẫu của Tauri), ký số, mỗi
lần mở là một app-server (chưa single-instance: cần thêm crate), kiểm phiên bản khi binary cài
quá cũ, file log của app.

### Dọn code thừa của app (26/12/2026)

Mỗi mục đã kiểm tay rằng không còn ai dùng rồi mới xoá: nhánh `fileChange` của `ItemView` không
bao giờ tới (file đổi do `FileGroup` vẽ) cùng CSS `.file-card` và prop `onOpenFile` của `ItemView`;
`parseChoice`; `rpc.onAnyNotification`; prop `selected` của `FileTree` (luôn `null`); re-export
`compact` và `monaco`; `@keyframes pulse` khai báo hai lần (bản sau thắng), `.dot.status-running.still`,
`.chat-title .muted`; `public/tauri.svg`; `AgentTree.tsx` (tab Agents thay nó). `ModelPicker` dùng
`choiceKey` thay cho chuỗi tự ghép. README của app viết lại theo trạng thái hiện tại, có bước build
cho từng hệ.

Để lại: 11 icon mẫu không dùng trong `src-tauri/icons` (thay cả bộ khi có icon riêng);
`WorkspaceDiff.files` và `AccountState.signIn` (có test, chưa ai đọc); vài hàm trùng nhỏ (base64 ở
`Terminal.tsx` và `fs.ts`).

### Đi thử app thật, và câu trả lời bị ghi đè khi provider dùng trùng id (26/12/2026)

Unit test chỉ kiểm được cái mình đã nghĩ tới. Lần này app được chạy thật trên một home tạm
(`CODEX_HOME` riêng, hai provider giả trả lời theo từ khoá, app-server của bản build mới), đi
hết một phiên: chạy lệnh, bấm Allow và Deny, ghi file, task list, sub-agent, nhắn cho sub-agent,
mở lại phiên từ sidebar, một phiên Chat, các trang Plugins / Skills / MCP servers / Providers /
Hibox, tab Files, editor, Terminal. Home thật `~/.hcodex` không bị đụng tới.

Lỗi chỉ lộ ra khi đi thử, đã sửa và có test:

| Lỗi | Sửa |
|---|---|
| Câu trả lời của lượt sau **ghi đè** câu trả lời của lượt trước, lượt sau thì trống. Server lấy id provider đặt cho message hay tool call làm id của item; provider đặt một id cho mọi message (hoặc đánh số call từ 0 ở mỗi response) cho ra hai item cùng id, mà store gộp theo `item.id` | `upsertItem` tìm theo lượt + id; id đó bắt đầu lại sau khi item đã xong, hoặc hoàn tất lần hai, là một item khác. Mỗi mục có `key` riêng cho React (`<turn>:<id>`, từ cái thứ hai thêm `#n`, đọc bằng `itemKey`). Text stream về đúng mục đang chạy. (Phần ghép với lịch sử viết ở đợt này là sai, xem mục review ngay dưới.) Item của một lượt còn dang dở trong lịch sử vẫn nhận `item/completed` tại chỗ |
| Hai patch liền nhau vào cùng một file: hai dòng cùng `key` (React báo lỗi và có thể vẽ sai), nhóm ghi "Edited 2 files" | key theo mục + thứ tự; đếm theo file: "Edited 1 file in 2 changes" |
| Thẻ xin phép hiện nguyên dòng bọc `"C:\\Windows\\…\\powershell.exe" -Command '…'` | hiện lệnh như transcript hiện (`displayCommand`); nguyên dòng nằm ở tooltip |
| Thẻ xin phép sửa file không nói file nào | liệt kê file của đúng thay đổi đang hỏi (6 file đầu, còn lại đếm); có `grantRoot` thì nói rõ "Allow for session" cho ghi ở đâu |
| Xin phép ra mạng hiện "(command)" | hiện host và giao thức |
| Thẻ xin phép chiếm chỗ của danh sách: bước đang hỏi trôi khỏi màn hình | cuộn về cuối khi số thẻ đổi |
| Trang Hibox bảo "thêm bằng `/provider` trong terminal" dù app đã có trang Providers | trỏ về trang Providers |

Đã thấy chạy đúng trên app thật: khối Thinking với lệnh đang chạy, tab Tasks đếm Running /
Finished, tab Changes tự bật khi agent ghi file ở thư mục không phải git, task list ba trạng
thái, chip "1 subagent" mở tab Agents, transcript của sub-agent, thư gửi sub-agent ("Sent as
mail"), Deny làm bước ghi "declined" và model được báo lại, Terminal là PowerShell đứng ở
workspace, phiên Chat chỉ đọc nằm riêng ở History.

Thấy mà chưa sửa: thời gian của một bước tính cả lúc chờ bấm Allow; transcript của sub-agent
không hiện đề bài cha giao (với `multi_agent_v2` server chỉ phát `subAgentActivity` không kèm
prompt, đề bài nằm trong tham số của tool call và trong một `agent_message` của thread con, cả hai
không tới app: muốn hiện phải thêm ở app-server); mỗi lệnh khởi động lại exe 423 MB nên trên ổ đĩa đang bận mất 45–60
giây một bước; task list biến mất khi lượt kế tiếp bắt đầu (nó thuộc về một lượt).

Kiểm (máy bàn Windows, 26/12/2026): bộ test app 42 file / 2260 test xanh (trước đợt này 2007);
`tsc` nguồn, kể cả `--noUnusedLocals --noUnusedParameters`, và `tsc -p tests` sạch; 4 phép đột
biến (bỏ nhánh "item khác", bỏ lượt khỏi phép tìm, key file theo đường dẫn, key task theo id) đều
làm test đỏ; vỏ Tauri `cargo test --lib` 65 xanh; `pnpm tauri build` ra `hcodex-app.exe`, MSI và
bộ cài NSIS. Mở exe vừa build với một profile WebView2 tạm: cửa sổ "hcodex" hiện, app-server
không kéo theo cửa sổ console, khởi động xong sau 6 giây (lần đầu, lúc ổ F: đang bận link, là 40,5
giây), đóng cửa sổ thì app-server thoát theo trong vòng 3 giây. **macOS: chưa build và chưa chạy trên máy Mac với code
này**; mới có unit test của các nhánh macOS, nên lần đầu build trên Mac phải đi thử lại.

### Một lượt review độc lập trên code app, và mười hai chỗ nó chỉ ra (26/12/2026)

Sau khi tự đi thử, toàn bộ code app chưa commit được giao cho một agent khác đọc lại, không kèm
kết luận nào của người viết. Nó trả về mười hai điểm; từng điểm được đối chiếu với code server
hoặc chạy thử trước khi sửa. Điểm nặng nhất bác luôn một thiết kế của chính đợt trước.

| Thấy | Sửa |
|---|---|
| **Mở lại một phiên đang có trong app (hoặc mở một sub-agent ở tab Agents) thì mọi tin nhắn hiện hai lần.** Lịch sử của server tự đánh số message và reasoning (`item-1`, `item-2`, xem `thread_history.rs`), còn lúc chạy chúng mang id provider đặt, nên ghép theo id không bao giờ khớp. Id của lượt thì hai bên giống nhau | `setHistory` ghép theo **lượt**: lượt store đã có trọn (đã thấy `turn/started`, hoặc đã lấy từ lịch sử) giữ nguyên, kể cả text đã stream và giờ giấc; lượt chưa có lấy của lịch sử, theo thứ tự của lịch sử; lượt store chỉ thấy khúc cuối thì lấy của lịch sử rồi nối cái lịch sử chưa có |
| Bấm Stop giữa câu trả lời: bong bóng **trống** (item được coi là xong nhưng text cuối không bao giờ tới) | giữ phần đã stream; nút copy chép đúng phần đó |
| Thẻ xin phép ở lại sau khi lượt bị dừng; bấm vào là trả lời một câu hỏi không còn ai nghe | nghe `serverRequest/resolved` và gỡ đúng thẻ đó, không gửi trả lời; lượt kết thúc thì gỡ các thẻ của lượt đó |
| `item/started` tới lần hai cho một item đang chạy (stream được thử lại): text mới nối vào text cũ | text bắt đầu lại |
| Danh sách chat kéo về cuối ở **mỗi chữ** stream: đang cuộn lên đọc thì bị giật xuống | chỉ bám cuối khi người đọc đang ở cuối (trong 48 px); gửi tin hoặc mở phiên khác thì bám lại |
| Dán key mới đè lên key đang lưu: file bị ghi rỗng trước, `chmod` hoặc lần ghi sau hỏng là provider **mất key** | file đã có: đóng quyền rồi ghi thẳng key mới một lần, hỏng thì key cũ còn nguyên; file mới vẫn rỗng → `chmod 600` → key, hỏng giữa chừng thì xoá file rỗng |
| Xoá provider lúc không đọc được config: file key bị bỏ lại trên đĩa. Bỏ key đã lưu mà xoá file hỏng thì báo "The key was not changed" trong khi config đã đổi | xoá provider luôn xoá `<id>.token` (không có thì thôi); lỗi xoá file báo riêng: "Saved, but the stored key it no longer uses could not be deleted" |
| Make default mà không liệt kê được model của provider: `model` cũ ở lại config, không ai nói | lời nhắc ghi rõ `The config still has model = "…"`; không đọc lại được config cũng nói |
| Tên file có dấu bị git in thành `"ghi ch\303\272.txt"` (kèm cả ngoặc kép): ô tìm file và tab Changes hỏng với tên tiếng Việt. Tên có dấu cách thì dòng `+++` kèm một tab ở cuối, mở file từ tab Changes không được. "Không phải repo git" được nhận bằng chữ tiếng Anh của git | `git -c core.quotepath=off` ở `ls-files` và cả ba lệnh `diff`; bỏ tab cuối tên; header `diff --git` đo hai nửa thay vì tìm ` b/`; chạy với `LC_ALL=C`. Đã thử trên git thật với `ghi chú.txt` và `tiếng việt.md` |
| Hai lần `start_server` chồng nhau (lệnh chạy ngoài luồng chính) để lại một app-server không ai quản | một khoá giữ suốt start và stop |
| `rpc_send` chạy trên luồng vẽ cửa sổ và ghi thẳng vào stdin của server: server treo không đọc nữa là **cả cửa sổ đứng**, Stop cũng không lấy được khoá | mỗi server một luồng ghi riêng, `rpc_send` chỉ xếp dòng vào hàng (vẫn đúng thứ tự gửi) và trả về ngay; stop bỏ đầu gửi, luồng ghi tự đóng stdin; server treo thì bị kill sau 1,5 giây như cũ |
| macOS: hỏi environment của login shell đọc tới **hết** output. File khởi động của shell để lại một chương trình chạy nền là chờ đủ 3 giây rồi mất luôn `PATH` | đọc tới dấu kết thứ hai thì thôi |

Review không thấy lỗi ở: cách giữ key trong bộ nhớ và trong dòng ghi chú, form provider, thẻ xin
phép, `platform.ts`, chọn thư mục mở đầu và tìm binary.

Kiểm (máy bàn Windows, 26/12/2026, sau các sửa trên): bộ test app 42 file / **2287** test xanh
(trước review 2260); `tsc` nguồn, kể cả `--noUnusedLocals --noUnusedParameters`, và `tsc -p tests`
sạch. 11 phép đột biến ở store và khung chat đều làm test đỏ: lịch sử luôn thắng, quên lượt đã thấy
bắt đầu, lượt thấy nửa chừng giữ của store, bỏ qua `serverRequest/resolved`, lượt xong không gỡ
thẻ, gỡ cả thẻ của lượt khác, start lặp giữ text cũ, câu bị dừng mất text, luôn bám cuối, gửi tin
không bám lại, đổi phiên không bám lại. Vỏ Tauri `cargo test --lib` **71** xanh (trước 65); 3 phép
đột biến ở phép đọc tới dấu kết đều đỏ. `pnpm tauri build` ra lại exe, MSI và NSIS; mở exe mới trên
home tạm với binary release của cây này: tới thư mục chat sau 4,5 giây (mọi request đi qua luồng
ghi mới), con của nó là `msedgewebview2.exe` và `hcodex.exe`, đóng cửa sổ thì app-server thoát
theo, stderr trống. Đi thử lại trên app-server của bản build mới: gửi một câu, sang phiên khác,
quay lại, gửi câu thứ hai, sang phiên khác, quay lại: hai câu hỏi và hai câu trả lời (provider giả
đặt một id cho cả hai) mỗi cái hiện đúng một lần.

Chưa thử trên app thật, mới có unit test: Stop đúng lúc đang hỏi quyền, server treo không đọc
stdin, hai lần start chồng nhau, và mọi nhánh macOS.

## Soát lại toàn bộ source, vá lỗi và bù unit test (26/12/2026)

Đọc lại từng phần của harness (lõi Rust, provider, TUI/CLI, app, Fusebox, script, bench, CI), mỗi chỗ
nghi ngờ thì viết test trước cho nó đỏ rồi mới sửa. Dưới đây là những gì **đổi khi dùng**, không phải
danh sách đầy đủ.

**Lõi và `apply_patch`**

| Thấy | Bây giờ |
|---|---|
| Hunk kiểu unified mà dòng ngữ cảnh mất dấu cách (`def second():` ở cột 0) có thể sửa nhầm hàm giống nó nằm trước | dòng đó được giữ làm ngữ cảnh, sửa đúng hàm nó gọi tên |
| Hunk chỉ thêm dòng, không có ngữ cảnh, chỉ có số dòng: dòng mới rơi xuống **cuối file** mà báo thành công | bị từ chối, kèm cách chỉ chỗ |
| Hunk ghi dòng cũ vào tiêu đề `@@` rồi chỉ có dòng `+` (minimax hay viết): dòng mới cũng rơi xuống cuối file, dòng cũ còn nguyên, vẫn báo thành công. Thấy ở bench 27/12/2026, sửa trong bản 0.1.8 | bị từ chối, nêu số dòng và ba cách viết: thay, chèn dưới, thêm cuối file (`*** End of File`) |
| Một hunk gộp hai chỗ sửa cách xa nhau thì cả patch hỏng | được cắt thành từng chỗ nếu mỗi chỗ chỉ khớp **một** nơi; khớp hai nơi thì không đoán |
| Nudge được đếm như lời của người dùng khi nén lịch sử | nudge là loại item riêng, đi cùng lượt của nó; người dùng tự viết chữ "[hcodex]" thì vẫn là người dùng |
| Lượt bị provider chặn được cất đi, nhưng câu nudge **trích lại** chính lượt đó thì ở lại; stream đứt trước đó ăn mất lần thử lại kèm hướng dẫn | nudge đi cùng lượt của nó; lần thử lại kèm hướng dẫn đếm riêng |
| Ở Plan mode, câu trả lời chỉ có mỗi bản kế hoạch bị coi là "chưa trả lời gì" và bị nudge | bản kế hoạch là câu trả lời, lượt kết thúc |
| Role có `model_provider` được giới thiệu với model là chạy trên provider đó, kể cả khi tính năng này đang tắt | chỉ nêu tên provider khi nó thật sự được dùng |
| `Retry-After: 0` kèm 429: thử lại liền tay, đốt hết số lần | provider ngoài: dưới 1,5 giây coi như không có, chờ theo nhịp của harness |

**Provider và model**

| Thấy | Bây giờ |
|---|---|
| Một dòng lạ trong `/models` làm mất cả danh sách | bỏ đúng dòng đó; không dòng nào đọc được thì báo lỗi, không trả danh sách rỗng |
| Danh sách model hỏi bằng header khác với lúc chat; login OpenAI có thể được gửi sang provider không xin nó | hỏi đúng như một lượt chat; login chỉ đi tới provider có khai báo |
| Model không có trong danh sách của provider bị coi là model OpenAI lạ: prompt gốc, context 272.000 | được đối xử như model của provider: prompt trung tính, context **200.000** từ 31/12/2026 (trước đó 1.000.000; model lớn hơn thì đặt `context_window` trong `model_overrides.toml`) |
| Model có trong danh sách nhưng provider không báo kích thước context bị coi là 1.000.000 token: model nhỏ hơn thì compact quá muộn, provider từ chối request trước và lượt kết thúc. Ngày 31/12/2026 một proxy không báo kích thước cho 20 trong 34 model text nó phục vụ được | coi là **200.000** (compact ở 180.000): đoán thấp thì chỉ compact sớm, đoán cao thì mất lượt. Kích thước provider có báo vẫn được dùng nguyên, kể cả 1.000.000; `context_window` trong `model_overrides.toml` ghi đè. Chưa thử với phiên dài thật sát ngưỡng |
| Effort mặc định không nằm trong danh sách effort của model | lấy mức gần nhất có trong danh sách |

**TUI và CLI**

- `/provider`: thêm lại một id với cùng URL thì giữ key, URL mới thì **bỏ** key cũ (key không bao giờ đi theo sang
  địa chỉ khác); id có sẵn bị từ chối; config được nạp thử trước khi ghi, hỏng thì trả mọi file về như cũ.
- Đổi provider lúc lượt đang chạy bị từ chối thay vì làm mất lượt; chữ đang gõ được mang sang phiên mới.
- `/model`: provider hỏi hụt được hỏi lại ở lần mở sau; danh sách về giữa lúc gõ không xoá chữ lọc và không
  giấu các dòng khớp ở trên.
- Thông báo cập nhật, `hcodex doctor` và gợi ý cài đặt không còn trỏ về package hay installer của openai/codex.
- `daemon_auto_start` **tắt** mặc định: mỗi terminal một tiến trình riêng, không có server nền dùng chung ngoài ý muốn.
- `/resume`: tin cuối có đính kèm ảnh hay âm thanh vẫn hiện chữ của nó (trước đây cả tin bị coi là ghi chú của harness).
- Khối "agent đang chạy": một chat xong lượt không còn xoá đồng hồ của agent ở chat khác.

**App** (chi tiết và ảnh chụp trong `hcodex-app/README.md`)

| Thấy | Bây giờ |
|---|---|
| Tool MCP cần xin phép thì app **tự từ chối**, không ai hỏi mày | mọi câu server có thể hỏi (lệnh, file, tool MCP, form và địa chỉ của MCP, thêm quyền, câu hỏi của agent) đều có thẻ riêng; loại app không hiểu thì bị từ chối **kèm lý do** trong đoạn chat |
| Đóng tab, đổi thư mục, mở phiên khác, đóng cửa sổ: chữ chưa lưu mất không hỏi | hỏi Save / Don't save / Cancel; cửa sổ chờ câu trả lời, trang chết thì bấm đóng lần hai vẫn đóng được |
| Lưu file mà agent vừa ghi: đè mất bản của agent | hỏi giữ bản nào; tab có chấm vàng khi đĩa và editor cùng đổi |
| Mở rồi lưu file không phải UTF-8 (hoặc nhị phân, UTF-16): file hỏng | mở chỉ để đọc, nói vì sao; BOM được giữ; file trên 5 MB không mở |
| Cùng một file mở hai tab trên Windows (`C:\` và `C:/`) | một tab |
| Cây thư mục và tab Changes không thấy file agent ghi trong thư mục con | đọc lại sau mỗi bước có thể đổi file, và canh các thư mục đang mở |
| Provider chết: app hiện "Working" mãi, không nói đang thử lại; cảnh báo config không ai thấy | dòng thử lại kèm lý do; cảnh báo hiện trong đoạn chat |
| Phiên đang chờ mày trả lời trông y như phiên đang chạy | chấm khác màu, có viền, tooltip "Waiting for your answer" |
| Mở phiên A rồi bấm ngay phiên B: A trả lời trễ và kéo màn hình về A; tin đầu của phiên mới cũng vậy | câu trả lời trễ chỉ vào danh sách |
| Chat và Code dùng chung lựa chọn model; nháp và thư gửi agent mất khi đổi tab; cây file gập lại | mỗi bên nhớ riêng |
| Link tới file trong câu trả lời không bấm được | mở đúng file, đúng dòng (`src/a.ts:12`, `#L12`) |
| Diff quá 15 giây báo "Not a git repository" | nói đúng là hết giờ |
| Lỗi khi vẽ: cửa sổ trắng; server không trả lời: đứng ở "starting" | màn hình lỗi có nút Reload; sau 30 giây hiện log và nút Restart |
| Windows: Ctrl+C trong Terminal không chép được chữ đang chọn | chép; không chọn gì thì vẫn ngắt lệnh |
| Gửi lại sau khi provider từ chối: dòng lỗi cũ vẫn nằm dưới chữ "Working" | mất ngay khi tin mới đi |
| Phiên mới không có ở thanh bên cho tới khi lượt đầu xong (server chỉ liệt kê phiên đã có tin nhắn, app thì hỏi danh sách ngay lúc tạo) | hiện ngay khi tin đầu tới server, kèm chấm "đang chạy" hoặc "đang chờ mày" |
| Phiên cũ mở lại dùng tiếp vẫn nằm dưới và ghi "3d" (app xếp theo `updatedAt`, mà server để nguyên mốc đó từ lúc tạo) | xếp và ghi tuổi theo lần dùng cuối (`recencyAt`) |
| Tab của file có sửa chưa lưu dài thêm vì dấu chấm, nút × chui dưới nút `+` | dải tab tự cuộn cho tab đang mở hiện trọn |

**Fusebox**

| Thấy | Bây giờ |
|---|---|
| Kiro: stream hỏng hoặc im lặng trước chữ đầu tiên thì client nhận luôn cái lỗi | chuyển sang tài khoản kế, client không thấy gì |
| Kiro: kết nối đứt giữa chừng, nửa câu trả lời (hoặc nửa lệnh gọi tool) được coi là xong | báo lỗi, để client thử lại |
| Kiro: câu trả lời **nói về** thẻ `<thinking>` bị cắt mất đoạn đó | thẻ chỉ được hiểu là suy nghĩ khi có yêu cầu suy nghĩ, hoặc ở ngay đầu câu trả lời |
| Key hết tiền: client được bảo "chờ rồi thử lại"; 429 bình thường của Google bị hiểu là hết tiền | hết tiền thì trả đúng câu từ chối của provider; 429 có hẹn giờ luôn là giới hạn tốc độ |
| Trang Processes: bấm Kill sau khi agent đã thoát có thể trúng chương trình khác mang lại số pid đó | server quét lại ngay lúc bấm, chỉ gửi tới tiến trình còn thuộc agent đó |
| Trang Processes hiện nguyên API key nằm trên dòng lệnh; chế độ riêng tư vẫn lộ tên dự án | key hiện thành `***`; tên agent, tool, sub-agent bị che |
| Lưu danh sách model của tài khoản làm mất bớt alias khi một model có nhiều alias | giữ đủ |
| Script cài báo "Codex giờ dùng Fusebox" dù config đang chọn provider khác, và đặt luôn `model` cho provider đó; bản Windows đọc config có chữ Việt sai bảng mã | nói đúng là chưa dùng và phải đổi dòng nào, không đụng `model`; đọc ghi UTF-8 |

**Script**: `sync-upstream.sh` (rebase không bắt đầu được mà vẫn báo xong; xung đột bỏ dở), installer Windows (cập
nhật nửa chừng hỏng thì trả lại bản cũ), `hc-find-session.sh` (từ khoá là regex), `hc-approve-hooks.sh`
(server chết mà báo đã duyệt), bench (`probe.py` tạo file key với quyền mở rồi mới khoá; `wire.py` có thể sót
request cuối của một lần chạy, và ghi ngược thứ tự hai request đến sát nhau).

**Chính bộ test**: nhóm `codex-cli` ghi sai tên ca nên ca chọn lệnh cập nhật trên Windows chưa bao giờ chạy mà nhóm
vẫn xanh; `SC22` giờ đỏ khi một bộ lọc không khớp ca nào. Trước đó `codex-client` cũng bị bỏ qua kiểu này (`SC13`).

**CI**: `hcodex-harness-ci.yml` chạy cho mọi file mà bộ test này kiểm, thêm job `app-shell` (vỏ Tauri) và `fusebox`.
Repo public nên không tốn phút Actions.

**Kết quả**

Máy bàn Windows, trên đúng source của lần commit này:

| Phần | Kết quả |
|---|---|
| App | vitest 50 file, **2644** test xanh (trước đợt này 2287); `tsc` source và test sạch với kiểu sinh từ binary mới; vỏ Tauri `cargo test --lib` 78 xanh (trước 71) |
| Nhóm Rust của harness (`harness-unit-groups.txt`) | 874 ca xanh, 1 ca `ignored` |
| Suite trên binary mới | 359 đậu (SC-22 chạy lại sau khi sửa tên lọc), 1 lỗ hổng đã biết (MD-16), 14 bỏ qua vì chỉ dành cho hệ khác |
| Lớp `py` | Windows 166 đậu; Linux (WSL) 151 đậu, 15 bỏ qua vì là ca của installer Windows |
| Fusebox | JS 221, Python 59 (trên Linux), Rust 1114 đậu |
| **Cả** test thư viện của lõi (`codex-core --lib`, 3409 ca) | 3384 đậu, 21 đỏ; đúng 21 ca đó cũng đỏ trên bản trước đợt này |
| **Cả** test thư viện của TUI (`codex-tui --lib`, 7316 ca) | 7048 đậu, 264 đỏ: 255 đỏ sẵn trên bản trước (tên hcodex trong ảnh chụp, màn hình trạng thái, `/model` gộp), 6 chỉ đỏ khi chạy song song, 2 đã vá trong đợt này, 1 đỏ có chủ ý (`recap_generation…`: yêu cầu tóm tắt giờ cũng có `apply_patch`) |
| **Cả** test tích hợp của lõi (`codex-core --test all`, 3307 ca, lần đầu chạy trọn trên Windows) | 2613 đậu, 591 đỏ, 103 bỏ qua. Chạy lại đúng các ca đỏ trên bản dựng từ source trước đợt này: **đỏ y hệt**, không ca nào hỏng vì đợt này. Lý do đỏ: hơn nửa vì chưa build binary phụ (`test_stdio_server`, `codex-code-mode-host`); còn lại vì server MCP giả chạy qua file `.cmd`, PowerShell ghi UTF-16, provider mặc định là `local-proxy`, code mode tắt với provider ngoài, và nudge gửi thêm một request |
| CI trên GitHub (`173ca39990`) | Linux: nhóm Rust 906 đậu, suite 354 đậu và 1 lỗ hổng đã biết, Fusebox Rust 1118 và Python 59 đậu; Windows: app 2644, vỏ Tauri 78, build được app |
| App chạy thật | giao diện trong trình duyệt, app-server là binary mới, home tạm, provider giả: Allow và Deny, ghi file, sửa rồi đóng tab, sub-agent, task list, mở lại phiên cũ, Chat, trang Providers. Ba dòng cuối của bảng App lòi ra ở lượt này, unit test không thấy |

Mỗi test mới đều được xem **đỏ** khi bỏ bản sửa của nó.

**Chưa kiểm được**

- **macOS**: chưa build và chưa chạy gì trên máy Mac với code này. Job `app-shell` trên macOS ở lần push đầu bị bỏ vì
  GitHub không cấp được máy Mac trong 15 phút; các job còn lại của lượt đó đều xanh.
- Cửa sổ Tauri chưa mở lại với code của đợt này, installer của app chưa đóng lại.
- Fusebox chưa thử với tài khoản thật: chuyển tài khoản giữa chừng mới có test với server giả.
- Chưa đo lại bằng bench với model thật: các bản vá `apply_patch` và nudge mới có unit test và suite, **chưa có số
  trước/sau**.
- `cargo clippy` mới chạy cho lib và bin của các crate harness có sửa (trừ Fusebox và app): không còn lỗi; chưa chạy cho code test.

## Rà toàn bộ source lần hai: harness, script, app (01/01/2027)

Ba agent đọc độc lập ba vùng (lõi Rust của harness, script và bench, app), không kèm kết luận nào của
người viết. Từng điểm được đối chiếu với code hoặc chạy thử trước khi sửa; điểm nào không xác nhận
được thì không sửa và ghi ở cuối mục.

**Lõi harness.** Chi tiết ở các mục riêng: cổng kiểm tra (`strict`, output có trần, so theo nội
dung file, lời cảnh báo về sandbox), nudge (câu báo việc ở cuối dòng, lời hứa đang chờ người dùng,
hai chỗ sửa), tool không có và `justification`.

**Script và bench**

| Thấy | Sửa |
|---|---|
| `check.py` của một bài treo (code model viết không bao giờ trả về): `run.py` ghi lượt đó là "runner error", **không tính vào tỉ lệ qua** và `--resume` chạy lại; `cross.py` và `ux.py` dừng cả lượt chạy bằng một traceback | checker quá giờ là một lượt **rớt**, lý do nằm trong `check_output`; checker và cây tiến trình của nó bị dừng, không chờ tiến trình con còn giữ pipe (`BN91`, `BN92`) |
| `cross.py`: lỗi "harness đã sửa file của chính bài" là `SystemExit` ném trong một luồng của pool. Nó chỉ kết thúc luồng đó: các model khác chạy tiếp trên bài đã hỏng, và `summary.md` không được ghi | lý do dừng được giữ chung; mọi luồng xem trước mỗi lượt. Phần đã chạy vẫn được tổng kết, mã thoát 1, kèm dòng `--resume` (`BN93`) |
| `cross.py`: lỗi của chính runner ở một model (không mở được chương trình…) kết thúc cả lượt chạy không có tổng kết | model đó dừng, các model khác chạy hết, lỗi được nêu ở cuối, mã thoát 1 (`BN94`) |
| `cross.py`: sau khi hết giờ, chờ output của harness **không có hạn**; một tiến trình con sống sót giữ pipe là treo cả bench | chờ thêm 10 giây rồi thôi, như `run.py` |
| `ux.py`: file ghi chú đặt tên bằng model id nguyên văn; `org/model:tag` là một thư mục không có, lượt đo xong rồi mới đổ | tên file chỉ còn chữ, số, `.`, `_`, `-` (`BN95`) |
| `gen_stress_tasks.py`, `gen_feature_tasks.py`: tham số nào cũng ghi lại các bài đã commit, kể cả `--help` hay gõ nhầm `--verfy` | `--help` in cách dùng; tham số lạ in cách dùng và thoát 2; không ghi gì (`BN96`) |
| `release-local.sh`: so phiên bản bằng phép "có chứa", `0.1.10` qua được kiểm tra của `0.1.1` | phiên bản phải là một **từ** trong dòng `--version` (`RL02`) |
| `release-local.sh`: không có dòng checksum V8 cho nền tảng thì `grep` rỗng làm `set -e` kết thúc script trong im lặng, trước câu báo lỗi | câu báo lỗi là thứ kết thúc script |
| `harness-smoke.sh`: binary truyền bằng đường dẫn tương đối không còn tìm thấy sau khi script `cd` vào thư mục tạm; `smoke-turns.txt` chỉ có chú thích làm script chết im lặng ở bước 5 | đường dẫn được tính từ nơi gọi; file không có dòng nào là "không có lượt nào" |
| `harness-smoke.sh`, `hc-update-plugins.sh`: `sed 's/\x1b…'` không lọc được mã màu với `sed` của macOS | bash viết sẵn ký tự ESC (`$'…'`), `sed` nào cũng hiểu |
| `harness-test.sh`: gọi thẳng `python3`, trên Windows có thể là bản giả của Microsoft Store | thử `python3`, không chạy được thì `python`, như `harness-unit.sh` |
| `hc-update-plugins.sh --help`: `--help` bị coi là tên marketplace, script đi tiếp tới bước duyệt hook và chạy một lượt model | tham số mở đầu bằng `-` in cách dùng và thoát 2 |
| `sync-upstream.sh`: `cp … && mv …` dưới `set -e`: chép hỏng (đĩa đầy) không dừng script, bước sau báo binary cũ là bản vừa cài | `put_binary`: bước nào hỏng thì báo và dừng |
| `hcodex-install.ps1` chạy bằng `irm … \| iex` là chạy **trong phiên của người dùng**: `$ErrorActionPreference = "Stop"` ở lại suốt phiên đó, cùng mọi biến và hàm của script | cả script chạy trong một scope riêng (`& { … }`). Chạy thử bản cũ: sau khi cài, phiên còn `Stop`; bản mới: còn nguyên `Continue` (`IN31`) |
| Bộ test chạy các file test trong nhiều luồng của một tiến trình; hai test cùng thay `sys.argv` và `sys.stdout` để gọi `main()` của một script thì đọc nhầm tham số của nhau, và test xong sau trả lại `sys.stdout` của test kia | `PROCESS_GLOBALS` (một khoá trong `harness_lib.py`) giữ quanh các đoạn đó |
| `proxies/fusebox/src/usage/store_tests.rs`: năm test mở store với hạn giữ 90 ngày trên dữ liệu ghi ngày cố định; ba test đỏ từ 30/12/2026, test thứ tư từ 03/01/2027 | các test đó dùng `KEEP_FIXED_DATES` (36.600 ngày, mức cao nhất store nhận) |
| Bài `subagents-fanout` của bench commit ngày 01/01 **không có `repo/`** ở mọi máy khác: ba file `access.log` của nó bị `.gitignore` (`*.log`) giấu nên không vào commit. Trên máy đã sinh ra chúng mọi test đều xanh; CI Linux đỏ ở `BN79` | ba file được thêm bằng `git add -f` (như `app.log` của bài `root-cause-from-logs`). `BN97`: file nào của một bài có trên đĩa mà không có trong git thì đỏ ngay trên máy viết |
| `gen_feature_tasks.py` và `ux.py` mở đầu bằng `#!` nhưng commit không có quyền chạy (`SC02` đỏ) | đặt mode 100755 trong git |
| Hai test mới của chính đợt này lấy trùng id `RQ22`, `RQ23` của hai test có sẵn; bộ test không thấy | đổi thành `RQ31`, `RQ32`. `SC23`: mỗi id là tên của đúng một test |
| `HCODEX.md` (repo công khai) có tên host proxy của công ty và một user id thật | thay bằng mô tả và `<user_id>`. **Chỉ ở HEAD**: commit `6cf6d8aa37` trở đi trong lịch sử vẫn còn tên host |

**App** (`hcodex-app/`)

| Thấy | Sửa |
|---|---|
| Mở lại một phiên đang chờ duyệt: server hỏi lại đúng câu đó với cùng id, app vẽ **thêm** một thẻ | thẻ cũ được thay tại chỗ, không báo lại; câu trả lời đi cho lần hỏi sau |
| app-server thoát giữa chừng: mọi request đang chờ treo mãi, nút và spinner chờ theo | mỗi request kết thúc bằng lỗi `<method>: app-server exited before it answered` |
| Đổi workspace: tab Changes còn hiện diff của thư mục **cũ** cho tới khi diff mới đọc xong (hoặc mãi, nếu không đọc) | diff được giữ kèm thư mục nó thuộc về |
| Phím tắt mở pane (⌘J, ⇧⌘D…) vẫn chạy khi một hộp hỏi của app đang mở: listener của app nghe phím trước hộp hỏi | hộp hỏi đang mở thì bỏ qua phím tắt |
| Bấm chuột giữa vào một link web: webview tự tải trang đó trong cửa sổ của app | chuột giữa mở trình duyệt hệ thống như bấm thường |
| Thinking chỉ hiện khi đã **xong**: app bỏ qua `item/reasoning/summaryTextDelta` (bench UX 30/12: 2.659 sự kiện như vậy trong 68 lượt) | dòng Thinking hiện ngay từ chữ đầu và dài dần; khi xong lấy bản tóm tắt cuối |

**Kiểm** (máy bàn Windows, 01/01/2027, bản debug build từ cây này):

| Gì | Kết quả |
|---|---|
| `codex-core --lib`, các nhóm cổng kiểm tra, nudge, tool không có, schema của config, `hcodex_tests` | 91 xanh |
| Bộ harness trên binary đó (`scripts/harness-tests/run.py`) | 408 xanh, 0 đỏ, 1 khoảng trống đã biết (`MD16`), 14 test bỏ qua vì chỉ chạy được ngoài Windows |
| App: `tsc` nguồn (kèm `--noUnusedLocals --noUnusedParameters`), `tsc -p tests`, vitest | sạch; 52 file, 2.721 test xanh |
| Fusebox: `cargo test --locked` | 1.114 xanh, 13 bỏ qua |
| Chấm lại quy tắc nudge trên 1.810 câu trả lời đã ghi | bảng ở mục nudge |

**Chưa kiểm:**

- Phần Rust chưa build trên macOS và Linux (có một dòng `#[cfg(not(windows))]` mới trong
  `hcodex_verify_gate.rs`). Nhóm `codex-core --test all` (test tích hợp của nudge) chưa chạy ở máy này:
  C: còn 8 GB, build đó cần vài GB. Test upstream `unified_exec_rejects_justification_without_sandbox_permissions`
  không chạy được trên Windows; chuỗi nó mong đợi đã được so khớp với chuỗi trong code bằng script.
- Chưa có lượt nào với model thật: câu nhắc mới, gợi ý tool, `strict` mới chỉ chạy với provider giả.
- App chưa mở thử bằng tay sau sáu chỗ sửa; chỉ có unit test.
- CI của `a20c73260c` (commit trước đợt này) đỏ ở ba job: test ngày tháng của Fusebox và `BN79` (cả hai đã
  sửa ở trên), còn job build Linux thì máy chạy của GitHub mất kết nối giữa chừng, không có log. Lần chạy
  sau mới biết job đó có tự qua không.

**Đã xem và không đổi**

- Lời nhắc khi model dán patch thành chữ, khối `<think>…</think>` dính vào câu trả lời: 0 lần trong
  1.810 câu trả lời đã ghi của bench 30/12. Chưa có bằng chứng thì chưa sửa.
- `apply_patch`: tiêu đề hunk kiểu unified diff bị bỏ qua (có chủ đích, đã ghi ở mục 20/12); rủi ro
  sửa nhầm chỗ khi các dòng cũ lặp lại trong file vẫn còn.
- Cổng kiểm tra vẫn chạy ngoài sandbox và vẫn đọc được từ config của dự án đã trust: ghi rõ ở mục của
  nó, chưa đổi hành vi.
- `hc-approve-hooks.sh` duyệt **mọi** hook chưa được duyệt của thư mục, kể cả hook do config của dự án
  khai chứ không riêng hook của plugin. Nó in ra từng hook trước khi ghi; trong repo lạ nên chạy
  `--dry-run` trước.
- App, để bàn trước khi làm vì là thay đổi giao diện: tin vừa gửi chưa hiện cho tới khi server trả về,
  dòng đang chờ duyệt ghi "running…", nhiều thẻ xin phép cho một việc nhỏ, đổi workspace tắt shell của
  terminal không hỏi, mỗi delta phân tích lại mọi diff, thẻ lệnh bỏ qua `cwd` và các lựa chọn server đưa,
  steer bằng model của provider khác, tab terminal chết sau `exit`.
- App, về bảo mật (chưa đổi): `csp: null`, không có danh sách lệnh Tauri được phép trong
  `src-tauri/build.rs`, iframe của pane Browser có `allow-scripts allow-same-origin`.

## Đo lại với prompt đầy đủ, và dòng context mất dấu cách (12/12/2026)

Đo lại 7 model trên bản có system prompt đầy đủ (chi tiết:
`scripts/harness-bench/REPORT-2026-12-12.md`). Ba model mạnh vẫn 8/8; model rẻ không khá lên
nhờ prompt (kimi-k3 7/8, glm-5 6/8, minimax-m2.5 6/8, deepseek-3.2 4/8): lỗi 130 ký tự là lỗi
thật nhưng không phải lý do model rẻ rớt.

Đọc rollout các lần rớt của deepseek thấy một kiểu harness đỡ được: dòng context của patch
không có dấu cách đầu dòng. Dòng thụt lề vẫn parse, dòng ở cột 0 (`}`, `def f():`) thì bị
`invalid hunk`; model gửi lại đúng patch đó ba lần rồi xoá nhầm một dòng. Sửa ở
`core/src/tools/apply_patch_compat.rs` (`prefix_bare_context_lines`): trong hunk `Update File`,
dòng không có prefix nào được coi là context. Test: 5 unit test mới cạnh file, `RQ24` trong suite.

Test upstream `model_picker_restores_provider_models_and_ignores_late_replies` hỏng trong fork
vì ghi cứng provider `openai` trong khi mặc định của fork là `local-proxy` (catalog của test
khoá theo provider cấu hình): sửa ở test, nhóm TUI lại lọc theo `provider_models`.

## Trí nhớ giữa các phiên: `features.memories` trên provider riêng và trên Windows (12/12/2026)

> **Trạng thái 12/12/2026:** crate biên dịch được và unit test xanh trên máy bàn Windows
> (`cargo test -p codex-memories-write -- hcodex_tests`: 12 qua, test symlink chỉ chạy trên
> Unix). Bản vá có trong release từ `hcodex-v0.1.7` (18/12/2026), và job `verify` của release chạy
> cả suite `MM` trên binary đó trước khi phát hành. Trên 0.1.6 `MM03`/`MM07`/`MM08` đỏ, vì đó là ba
> hành vi bản vá đổi.

Upstream có sẵn trí nhớ giữa các phiên, tắt mặc định, harness chưa từng đụng tới. Bật bằng
`[features] memories = true`. Sau một turn có input, hai việc chạy nền:

1. **Trích** (phase 1): mỗi phiên tương tác cũ (TUI, app; `exec` không tính) đã nghỉ ít nhất
   `min_rollout_idle_hours` (mặc định 6, tối thiểu 1) được tóm thành một bản ghi, một request,
   tối đa `max_rollouts_per_startup` (2) phiên mỗi lần.
2. **Gom** (phase 2): một sub-agent bị khoá (cwd = `~/.hcodex/memories_v2`, approval `never`,
   không MCP, không sub-agent) đọc các bản ghi và viết `memory_summary.md`. Request đầu của nó
   mang chừng 40 k ký tự chỉ dẫn.

Phiên sau nhận `memory_summary.md` (cắt ở 2 500 token) trong developer instructions. Không cần
server, không cần embedding: đây là lý do chọn nó thay cho OpenViking (mục "Memory + RAG" bên
dưới), thứ cần một server có embedding model và vượt mức 5 USD/tháng trên fly.io.

Thử trên 0.1.6, Windows, provider `hibox` (home tạm, không đụng `~/.hcodex`):

| Thấy gì | Vì sao | Sửa |
|---|---|---|
| Request trích và gom luôn gọi `gpt-6-luna` / `gpt-6.1-terra`, bất kể phiên chạy model nào | Hai id ghi cứng trong `model-provider/src/provider.rs`; provider không có hai model đó thì mỗi lần khởi động là một lỗi và không bao giờ có trí nhớ | `[memories] extract_model` / `consolidation_model` vẫn thắng. Provider là OpenAI, Bedrock, GCP, hoặc tự chọn id riêng: như upstream. Provider khác: giữ id mặc định khi catalog của phiên thấy provider liệt kê nó (`hibox` có cả hai nên vẫn dùng model mạnh), không thì dùng model của phiên |
| Phiên read-only / workspace-write: agent gom bị từ chối mọi lệnh (`rejected: blocked by policy`, kể cả `Get-Content`) và mọi patch (`writing outside of the project; rejected by user approval settings`) | Windows không có sandbox backend thì profile managed "chỉ là hình dạng policy": `exec_policy.rs` cấm lệnh, `safety.rs` từ chối patch khi approval là `never`. Agent chỉ có thể thất bại, mỗi lần tốn ít nhất một request | Không nới policy cho một agent chạy không người trông. Trường hợp đó phase 2 **không chạy** (log cảnh báo, metric `skipped_no_windows_sandbox`), job để nguyên cho phiên sau. Cách dùng: xem dưới |
| Phiên full-access: `gpt-6.1-terra` viết đúng `memory_summary.md` nhưng job kết thúc `failed_invalid_artifacts` | Model ghi file bằng PowerShell 5.1, thứ luôn kèm BOM; kiểm tra artifact so dòng đầu với `v1` từng byte | Sau khi agent tắt, trước khi kiểm: file có BOM (UTF-8, UTF-16 LE/BE) được ghi lại thành UTF-8 trần. Chỉ file thường; symlink để nguyên cho bước kiểm xử lý |

Code: `memories/write/src/hcodex.rs` (ba hàm thuần + hàm ghi lại file), móc vào `phase1.rs`
(model trích), `phase2.rs` (bỏ qua, model gom, bỏ BOM), `runtime.rs` (`hcodex_memory_model` hỏi
catalog của phiên); `model-provider/src/lib.rs` xuất hai hằng id mặc định. Test: 13 unit test ở
`memories/write/src/hcodex_tests.rs` (nhóm mới trong `scripts/harness-unit-groups.txt`), khu
`MM01–MM08` trong suite (`scripts/harness-tests/test_memories.py`). Phase 1 cần phiên đã nghỉ
một giờ nên suite không chạm tới; lựa chọn model của nó chỉ có unit test.

Dùng trên Windows, một trong hai:

```toml
[features]
memories = true

[windows]
sandbox = "unelevated"     # agent gom chạy trong sandbox của Windows
```

hoặc mở phiên full-access. Đã thử `unelevated` trên 0.1.6 với phiên workspace-write: agent ghi
được `memory_summary.md` và chạy được lệnh shell (lần đầu sandbox dựng mất ~7 giây). Thiết lập
này áp cho mọi phiên có sandbox, không riêng trí nhớ. macOS và Linux có sandbox sẵn nên không
cần gì thêm.

Biết trước khi bật: mỗi lần gom là một request ~10 k token trên model gom; phiên `exec` không
được trích; test upstream `startup_tests.rs` của crate này gọi phase 2 với profile của config
test, nên chạy trên Windows không sandbox thì những test dùng profile managed sẽ không còn thấy
request gom (chưa chạy thử; CI của harness chạy Linux và chỉ lọc `hcodex_tests`).

## Hàng rào cho harness: bộ test chạy ở mọi nơi binary được build (05/12/2026)

Trọng tâm của hcodex là phần harness (vá lõi + quy ước với provider + hợp đồng app-server), nên
bộ test `scripts/harness-tests` được nâng thành hàng rào: **không có đường nào ra binary mà không
qua nó**. Bản đồ bất biến → mã test nằm ở `scripts/harness-tests/README.md`.

| Khi nào | Ở đâu | Chặn gì |
|---|---|---|
| Mỗi push `my-harness` đụng `codex-rs/`, `hcodex-app/`, `proxies/`, `docs/hcodex-skills/` hay một script của harness (danh sách đủ ở `paths`; `SC19` canh nó) | `.github/workflows/hcodex-harness-ci.yml`: build hcodex trên Linux (cache cargo) và chạy suite; `cargo test` mọi nhóm trong `scripts/harness-unit-groups.txt` như gate của `sync-upstream.sh`; test không cần build; vỏ Tauri của app trên macOS và Windows; test của `proxies/fusebox` | CI đỏ, tóm tắt ca fail trong Step Summary |
| Mỗi tag `hcodex-v*` | job `verify` trong `hcodex-release.yml`: tải artifact Mac và Windows vừa build, chạy suite trên **đúng binary sắp phát hành** | job `release` cần `verify` xanh |
| Mỗi lần sync trên Mac | `sync-upstream.sh` (như trước) | không cài binary mới |

Thêm cho app (AS36–AS40, `test_app_ui.py`): `turn/plan/updated` mang từng bước có trạng thái;
tool `update_plan` chỉ xuất hiện khi `[tools.update_plan] enabled = true`; item trong
`thread/read {includeTurns}` có `startedAtMs`/`completedAtMs`; trên Windows `command/exec` nhận
program viết bằng `/` và `process/spawn` mở được PowerShell trong pty.

Chạy trên Windows lần đầu (05/12, hcodex 0.1.4): 21 ca đỏ, toàn bộ là bộ test chưa di động chứ
không phải harness sai. Đã sửa trong suite:

- `Sandbox` đặt `HOME` (và `USERPROFILE` trên Windows) vào thư mục riêng của test, nên
  `~/.agents/skills` thật không lọt vào test nữa; home tạm nằm ở `%LOCALAPPDATA%\hcodex-tests`
  vì hcodex từ chối tạo helper dưới `%TEMP%` và in cảnh báo ra stdout (làm hỏng `provider-credential`).
- Đường dẫn trong TOML và cho bash dùng `/`; `hc-find-session.sh` đọc rollout bằng UTF-8
  (trên Windows mặc định là cp1252 → `UnicodeDecodeError`); `pnpm`/`node` resolve qua `which`.
- Skip có lý do, hiện trong summary: ID02–ID06 (hcodex lấy home qua shell folder API, không theo
  `USERPROFILE`, nên lượt "không config" trên Windows sẽ đụng `~/.hcodex` thật), TN03–TN06, AS18,
  AS33 (không có Windows sandbox service thì mọi lệnh phải xin duyệt), AS29 (PowerShell có AS40),
  AS35 (launchd). Kết quả cuối: xem bảng tổng của lần chạy trong log CI.

## hcodex-app: khối Thinking, checklist subtask, diff tại chỗ, tab Tasks (05/12/2026)

User muốn app "tường minh" như Claude Code: biết agent đang nghĩ gì, làm gì, bấm từng bước xem
chi tiết, có danh sách subtask, và một bảng background task. Làm trong `hcodex-app/src/`:

| Phần | Cách làm |
|---|---|
| Khối "Thinking · 2m 14s" | `ChatPane.tsx`: item giữa hai message gom thành `ActivityBlock` (`<details>` mở sẵn), đồng hồ chạy khi lượt còn sống (`lib/time.ts`), mỗi dòng có thời gian riêng từ `startedAt`/`completedAt` mà store gắn vào `UiItem` (giờ server nếu có, không thì lúc nhận). Dòng Thought lấy **dòng đầu của summary** làm nhãn (codex không có "mô tả" cho từng lệnh như Claude Code, nên lệnh hiện chính câu lệnh) |
| Checklist subtask | store nghe `turn/plan/updated` (từng bước + `pending/inProgress/completed`), nhớ `turnId` của lượt đang chạy; `PlanCard` chỉ hiện cho lượt đó, đặt đầu khối hoạt động đầu tiên sau tin nhắn của user |
| Gộp file đã sửa | `FileGroup`: các `fileChange` liên tiếp → "Created 3 files +72"; mỗi file là `FileRow` mở ra `FileSection` (dùng lại của tab Changes). `FileUpdateChange.diff` có thể chỉ là hunk nên `withHeader()` chèn `diff --git`/mode cho parser |
| Tab Tasks | `TasksPane.tsx` + kind `tasks` trong `lib/panes.ts`: mọi `commandExecution`, `mcpToolCall`, `subAgentActivity(started)` của cây agent (`useAllItems`), chia Running / Finished, thời gian, badge Failed (exit code ≠ 0, `failed`, `declined`), bấm xem output; dòng sub-agent bấm là xem thread của nó |
| Sửa 07/12/2026 | Diff tại chỗ của file **mới tạo / bị xoá** trống trơn: với hai loại này app-server gửi nội dung file chứ không phải diff. `lib/diff.ts`: `changeAsDiff` biến mỗi dòng thành dòng `+` / `-` (đã xem trên app: `notes.md` +4, `old.txt` -2). Tab Tasks: sub-agent đã xong hiện `0s` vì mục "started" hoàn tất ngay lúc phát; giờ lấy `lastTurnMs` của agent, không biết thì không hiện giờ |

Đã test lượt thật trên máy bàn (05/12, hibox trên fly.dev, `gpt-6.1-sol`, dev qua `HCODEX_APP_WS`
trong browser pane): đồng hồ chạy và dừng đúng lúc lượt xong (khối cũ giữ 1m 32s, 29s khi resume vì
lịch sử có `startedAtMs`/`completedAtMs`), checklist hiện và đổi trạng thái sống, Tasks hiện
Running/Finished với badge Failed. Hai điều rút ra:

- Model chỉ gọi `update_plan` khi tool được bật: `config.toml` cần `[tools.update_plan]
  enabled = true` (dạng bảng, `update_plan = true` bị từ chối). Đã bật trên máy bàn; Mac tự thêm
  nếu muốn checklist.
- Trên Windows, model qua proxy gọi `apply_patch` như một lệnh PowerShell nên thất bại (codex chỉ
  chặn `apply_patch` trong lệnh bash); file viết bằng `Set-Content` thì không sinh item
  `fileChange`, nên nhóm "Created N files" chưa thấy trong lượt thật, mới kiểm bằng `tsc`.
  `displayCommand()` rút gọn vỏ `powershell.exe -Command` / `cmd /c` (kể cả đường dẫn có `\`).

## Máy bàn Windows chạy hcodex + hcodex-app (28/11/2026)

Đã dựng xong trên máy bàn (Windows 11, không WSL). Những gì khác Mac:

| Việc | Cách làm trên Windows |
|---|---|
| hcodex | `install.ps1` của release → `%USERPROFILE%\.hcodex\bin` (0.1.3). Khi `hcodex.exe` đang chạy (app-server của app) thì installer rename nó thành `.old` rồi mới ghi |
| Config, skill, role | Gói trên Mac: `cd ~/.hcodex && tar -chzf ~/hcodex-config.tgz config.toml *.config.toml AGENTS.md hooks.json agents skills rules provider-credentials jira.env proxy`, giải nén vào `%USERPROFILE%\.hcodex`, rồi đổi `/Users/you/` → `C:/Users/<user>/`; riêng `~/.cargo/bin/hcodex` → `.hcodex/bin/hcodex.exe`, `uvx` → `uvx.exe`. Dấu `/` dùng được trong TOML và trong lệnh của Windows |
| Provider | Proxy của công ty bị chặn từ mạng nhà (TCP 443 timeout). Dùng **Fusebox cài trên Windows** (`%LOCALAPPDATA%\Fusebox\fusebox.exe`, config `%USERPROFILE%\.fusebox\config.yaml`, cùng cổng 8317) nên provider `hibox` trong config dùng y nguyên; account của Fusebox là file JSON trong `~/.fusebox`, login bằng `fusebox --config ... login <provider>`, xoá account = xoá file |
| Build app | Cần Visual Studio Build Tools 2022 (workload C++, cài bằng `winget install Microsoft.VisualStudio.2022.BuildTools --override "--passive --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"`, ~4 GB trên C:) và toolchain `stable-x86_64-pc-windows-msvc` pin riêng cho `hcodex-app/src-tauri` (`rustup override set`). Vỏ Tauri compile ~3 phút, `pnpm tauri build` ra `…/release/bundle/nsis/hcodex_0.1.0_x64-setup.exe` |
| App trên Windows | Terminal mở PowerShell; Changes/Files chạy script qua `C:/Program Files/Git/bin/bash.exe` (Git for Windows). `command/exec` của app-server **không tìm được program viết bằng dấu `\`**, phải dùng `/`; `bash.exe` theo PATH có thể trúng launcher WSL nên dùng đường dẫn tuyệt đối. Trang Proxies không có trên Windows: sidebar ẩn nó vì start/stop là job launchd. Từ 26/12/2026 `bash.exe` được tìm ở 4 chỗ cài quen thuộc, xem "Rà app để build và dùng được trên Windows và macOS" |
| Smoke | `CODEX_BIN=… node scripts/smoke-fs-process.mjs` qua hết trên Windows (fs/*, PTY PowerShell, resize, kill) |

Lưu ý: ổ C: của máy bàn chỉ còn ~1 GB sau khi cài Build Tools, `gh run download` ghi zip tạm vào `%TEMP%` nên hết chỗ; đặt `TMP`/`TEMP` sang ổ khác khi tải artifact lớn. Cargo target của máy bàn ở `D:\rust\target` (`CARGO_TARGET_DIR`).

GitHub lại tắt Actions trên fork sau 3 tuần không chạy ("due to the scale of GitHub Actions usage"); bật lại ở tab Actions rồi `gh workflow run hcodex-release -f version=X.Y.Z` vì tag đã push trong lúc tắt không tạo run. Workflow từng hỏng YAML từ 07/11 (chuỗi `printf` bị tách dòng), sửa ở 066b563d45.

## Cách cũ: cài trên Windows qua WSL2 (05/11/2026, thay bằng mục trên)

Dùng **WSL2 Ubuntu**, không build native Windows: script (`scripts/*.sh`, `ocr-safe.sh`,
hooks), skills và symlink đều là bash/POSIX; V8 prebuilt cho `x86_64-unknown-linux-gnu`
có sẵn trên release `rusty-v8-v152.2.0` của openai/codex (bản `.a.gz` cho
`x86_64-pc-windows-msvc` không có).

```powershell
# PowerShell (Admin), một lần
wsl --install -d Ubuntu
```

```bash
# trong Ubuntu (WSL)
sudo apt update && sudo apt install -y build-essential pkg-config libssl-dev git curl python3 python3-pip unzip
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y && source ~/.cargo/env
curl -LsSf https://astral.sh/uv/install.sh | sh                      # uvx cho MCP jira
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs   # hc-agents viewer

git clone -b my-harness https://github.com/hiepnhoc/codex.git ~/github/codex
cd ~/github/codex/codex-rs
D=~/.cargo/.rusty_v8/codex-v152.2.0; mkdir -p $D
B=https://github.com/openai/codex/releases/download/rusty-v8-v152.2.0
T=x86_64-unknown-linux-gnu; P=ptrcomp_sandbox_release
( cd $D && curl -fsSL -O $B/librusty_v8_${P}_${T}.a.gz && curl -fsSL -O $B/src_binding_${P}_${T}.rs \
        && curl -fsSL -O $B/rusty_v8_${P}_${T}.sha256 && sha256sum -c rusty_v8_${P}_${T}.sha256 )
export RUSTY_V8_ARCHIVE=$D/librusty_v8_${P}_${T}.a.gz
export RUSTY_V8_SRC_BINDING_PATH=$D/src_binding_${P}_${T}.rs   # cho cả 2 export vào ~/.bashrc
cargo build --release -j 4 --bin hcodex --bin codex-code-mode-host   # 20–40 phút
mkdir -p ~/.hcodex/bin && cp -p target/release/{hcodex,codex-code-mode-host} ~/.hcodex/bin/
ln -sf ~/.hcodex/bin/hcodex ~/.cargo/bin/hcodex
ln -sf ~/.hcodex/bin/codex-code-mode-host ~/.cargo/bin/codex-code-mode-host
hcodex --version
```

**Mang cấu hình từ Mac sang** (không mang sessions/sqlite/log):

```bash
# trên Mac: -h để copy skill thật thay vì symlink vào ~/.codex/skills
cd ~/.hcodex && tar -chzf ~/hcodex-config.tgz config.toml *.config.toml AGENTS.md hooks.json \
  agents skills rules provider-credentials jira.env proxy 2>/dev/null
# chép ~/hcodex-config.tgz sang Windows (\\wsl$\Ubuntu\home\<user>\ hoặc scp), rồi trong WSL:
cd ~/.hcodex && tar -xzf ~/hcodex-config.tgz
sed -i "s#/Users/you/.cargo/bin/hcodex#$HOME/.cargo/bin/hcodex#; s#/Users/you/.local/bin/uvx#$HOME/.local/bin/uvx#; s#/Users/you/#$HOME/#g" config.toml *.config.toml
```

Provider: `local-proxy` (Kiro `:8181`) và `hibox` (Fusebox `:8317`) chạy trên Mac, máy
Windows không có → dùng `cliproxy` (HTTPS, key nằm trong `config.toml`): `hcodex -p cliproxy`
hoặc đổi `model_provider = "cliproxy"` ở đầu `config.toml`. Role đang pin `local-proxy`/`hibox`
(`agents/design|plan|advisor|reviewer.toml`) phải đổi `model_provider = "cliproxy"` (model id:
`claude-opus-5-5-high`, `gpt-6.1-terra`, `gemini-3.8-flash-high`). Cùng mạng với Mac thì có
thể tunnel thay vì đổi: `ssh -N -L 8181:127.0.0.1:8181 -L 8317:127.0.0.1:8317 <user>@<mac>`.

Chưa test thật trên WSL (05/11/2026). Sandbox Linux của codex cần Landlock/seccomp; kernel WSL2
mới có Landlock, nếu lệnh báo lỗi sandbox thì chạy `hcodex --sandbox danger-full-access` hoặc
`-c sandbox_mode="danger-full-access"` tạm và báo lại. Cập nhật sau này: `cd ~/github/codex &&
git pull && scripts/sync-upstream.sh --build-only` (không có launchd, muốn tự động thì cron).

## Dùng hằng ngày (trong terminal IntelliJ hoặc bất kỳ terminal nào)

```bash
cd /path/to/project
hcodex                              # TUI, giống `codex`
hcodex -m claude-opus-5-thinking    # đổi model cho phiên này
hcodex exec "giải thích repo này"   # headless
hcodex exec "..." </dev/null        # trong script: đóng stdin, nếu không exec sẽ chờ stdin
hcodex app-server                   # backend JSON-RPC cho client/IDE khác
```

Không cần login, không cần `OPENAI_API_KEY`: mặc định đã trỏ vào proxy local.

## Cấu hình (`~/.hcodex/config.toml`)

Chạy được với **zero config**. Ví dụ tuỳ chỉnh:

```toml
model = "claude-opus-5"             # đổi model mặc định
model_context_window = 200000

[projects."/Users/you/github/codex"]
trust_level = "trusted"             # bật project-local config/hooks/execpolicy
```

### Dùng chung skills / prompts với codex gốc (sửa lại 13/10/2026)

`hcodex` đọc 4 root skill: `~/.hcodex/skills` (r0), `~/.agents/skills` (r1, dùng
chung với Claude Code), `~/.hcodex/skills/.system` (r2) và skill của plugin
(r3, OpenViking). Bảng mô tả skill được chèn vào **mọi** request, nên số skill
và độ dài mô tả ảnh hưởng trực tiếp tới token và độ trễ.

Cách wiring hiện tại: `~/.hcodex/skills` là thư mục thật, mỗi skill là một
symlink sang `~/.codex/skills/<tên>` (bộ skill live của mày, `docs/open-skills`
trong repo chỉ là bản tham khảo có version). **Không** symlink nguyên thư mục
(`ln -sfn ~/.codex/skills ~/.hcodex/skills` khi thư mục đã tồn tại sẽ tạo link
lồng `~/.hcodex/skills/skills`, vẫn chạy nhưng path hiện ra là `r0/skills/...`).
Bỏ 11 skill đã có ở `~/.agents/skills` (`hyperframes*`, `media-use`,
`motion-graphics`, `gpt-image-2-style-library`) để không bị liệt kê 2 lần.

Kết quả đo trên rollout thật:

| | Trước | Sau |
|---|---|---|
| Skill trong bảng | 68 (11 trùng) | 57 (0 trùng) |
| Kích thước bảng mỗi request | ~47k ký tự ≈ 11,7k token | ~22k ký tự ≈ 5,5k token |

Dựng lại khi `~/.codex/skills` có skill mới:

```bash
cd ~/.hcodex/skills && for d in ~/.codex/skills/*/; do n=$(basename "$d"); [ -f "$d/SKILL.md" ] || continue
  case " gpt-image-2-style-library hyperframes hyperframes-animation hyperframes-audio hyperframes-cli hyperframes-core hyperframes-creative hyperframes-keyframes hyperframes-registry media-use motion-graphics " in *" $n "*) continue;; esac
  ln -sfn "$HOME/.codex/skills/$n" "$n"; done
```

**`daily-dev` làm router mặc định**: với codex, SKILL.md chỉ là mô tả "use when",
model tự quyết có đọc hay không; trong bảng 57 skill, một router chung không tự
được chọn (đã probe: không có dòng route). Fix: `~/.hcodex/AGENTS.md` chép từ
`docs/open-skills/AGENTS-snippet.md` ("Default to `daily-dev`…"). Sau đó probe
cùng task thấy model tự `sed` đọc `daily-dev/SKILL.md` rồi route (task nhỏ →
test-first, không design/worktree). Gọi tường minh `$daily-dev …` vẫn là cách
chắc nhất: model nêu rõ "đi theo daily-dev rồi tdd", áp cả rule worktree và
bước review OCR của pack. Skill có `agents/openai.yaml` với
`allow_implicit_invocation: false` (`zoom-out`, `setup-matt-pocock-skills`)
không hiện trong bảng, chỉ gọi được bằng `$tên`.

Trần token của bảng skill: `[skills] max_context_tokens = N` (tối đa 10.000),
mặc định 2% context window. Vượt trần thì codex **cắt mô tả rồi bỏ bớt skill**
kèm cảnh báo, nên không đặt thêm; 57 skill hiện nằm trong mức chấp nhận được.
Muốn tắt hẳn bảng skill cho một phiên: `-c skills.include_instructions=false`.

`~/.hcodex/prompts` có thể symlink sang `~/.codex/prompts` nếu muốn dùng chung.
Còn `config.toml`, `sessions`, `history` giữ riêng để không đụng ChatGPT app.

### Metadata và prompt riêng theo model

**Metadata tự lấy từ `/models` của proxy** (không cần khai tay): với provider
OpenAI-compatible, hcodex đọc thêm các field mà Kiro-Go (`~/github/Kiro-go`)
công bố cho từng model:

- `input_modalities` / `modalities.input` → model nhận text hay text+image
- `context_window` → cửa sổ context (Kiro-Go lấy từ `tokenLimits` của Kiro;
  branch `hcodex-model-metadata` của repo đó, cần rebuild + restart proxy)
- các id `<model>-effort-<low|medium|high|xhigh|max|none>` → gộp thành thang
  effort của `<model>` và **ẩn khỏi `/model`** (81 id → ~25 model), mức
  `medium` là mặc định nếu có, không thì mức đầu tiên

Thiếu field nào thì dùng mặc định (context 200.000, trước 31/12/2026 là 1M; thang low/medium/high/xhigh,
text+image). `model_overrides.toml` bên dưới ghi đè lên tất cả.

`hcodex` tự đọc `~/.hcodex/model_overrides.toml` lúc khởi động. File này bổ
sung metadata còn thiếu từ proxy cho đúng từng model:

```toml
[models."claude-opus-5-thinking"]
context_window = 200000
default_reasoning_effort = "high"
supported_reasoning_efforts = ["medium", "high", "xhigh"]
input_modalities = ["text", "image"]
instructions_file = "prompts/claude-opus-5.md"

[providers.kr.models."claude-opus-5-thinking"]
context_window = 180000
instructions = "Prompt riêng khi model này chạy qua provider kr."
```

- `[models."<slug>"]` áp dụng cho model ở mọi provider; bảng
  `[providers.<provider-id>.models."<slug>"]` ghi đè từng field cho provider đó.
- Hỗ trợ `context_window`, `default_reasoning_effort`,
  `supported_reasoning_efforts`, `input_modalities`, và một trong `instructions`
  hoặc `instructions_file`. Path tương đối được tính từ `model_overrides.toml`.
- Thứ tự ưu tiên: catalog provider → model chung → model theo provider → giá trị
  explicit trong `config.toml`/CLI. `/model`, model switch và request đều dùng
  cùng metadata đã merge. Sửa file xong cần mở session mới.

Biến môi trường riêng của harness:

| Biến | Ý nghĩa | Mặc định |
|---|---|---|
| `HCODEX_PROXY_URL` | endpoint Responses API của proxy | `http://127.0.0.1:8181/v1` |
| `HCODEX_PROXY_API_KEY` | bearer token nếu proxy yêu cầu | (không gửi auth) |
| `CODEX_HOME` | thư mục state/config | `~/.hcodex` |

### Đấu nối provider khác

Điều kiện cứng: provider phải nói được **OpenAI Responses API**
(`POST {base_url}/responses`) — codex đã xoá `wire_api = "chat"`. Provider chỉ
có `/chat/completions` hoặc API riêng (Anthropic, Gemini, Groq, DeepSeek…) thì
đi qua gateway LiteLLM/OpenRouter. `/model` luôn tự lấy danh sách từ
`GET {base_url}/models` của provider đang active.

**Đã khai sẵn trong `~/.hcodex/config.toml`** — chỉ cần set key là dùng:

| Provider | Cách bật | Ghi chú |
|---|---|---|
| `local-proxy` | mặc định của binary; từ 21/11/2026 `config.toml` đặt `model_provider = "hibox"` nên không còn là mặc định thực tế | proxy `:8181`, 16 model claude/gpt |
| `hibox` | key trong `~/.hcodex/provider-credentials/hibox.token` (0600, đọc qua `hcodex provider-credential hibox`) | proxy local `:8317`, 27 model (gpt-6-*, gemini-3.x, claude-*); `hcodex -p hibox` = gpt-6-sol; có trong `/model` gộp (thêm 20/10/2026) |
| `openrouter` | `export OPENROUTER_API_KEY=sk-or-...` | Responses API native (đã verify); ~427 model; list model không cần key, chạy turn mới cần |
| `litellm` | chạy LiteLLM ở `:4000` (xem dưới) | gateway sang Anthropic/Gemini/Groq/DeepSeek… |
| `azure` | bỏ comment trong config, điền resource + `AZURE_OPENAI_API_KEY` | có `query_params.api-version` |
| `openai` | built-in; login hoặc `OPENAI_API_KEY` | |
| `ollama` / `lmstudio` | built-in; `localhost:11434` / `:1234` | |
| `amazon-bedrock` | built-in; cần AWS creds | |

Lưu ý (20/10/2026): provider khai key bằng `auth.command` (cách wizard `/provider` lưu
key vào `provider-credentials/<id>.token`) trước đây **không liệt kê được `/models`**
khi provider bắt buộc auth ở endpoint đó (Hibox trả 401) → `/model` trống, cảnh báo
"Model metadata … not found". Đã sửa (2 phần, `codex-rs/model-provider/src/local_proxy_models.rs`): endpoint catalog áp
header auth giống request Responses (cả cho danh sách gộp), và provider command-auth
giờ có `identity` (tên + URL + hash lệnh, không lộ token) — trước đó trả `None` nên
manager không phân biệt "chưa lấy" với "đã lấy", `model/list` trả 0 model. Kiểm chứng:
`hcodex -p hibox` với key trong credential file → `/model` 44 model của hibox.

**Thêm provider ngay trong TUI: `/provider`** (tính năng riêng của hcodex)

```
hcodex
> /provider                       # hỏi lần lượt: id → base URL → API key (Enter để bỏ qua)
> /provider groq https://api.groq.com/openai/v1           # không key: có thể nhập 1 dòng
```

**Status line hiện provider (04/11/2026)**

Upstream có sẵn item `provider` (`provider: <id>`) cho `[tui] status_line`; đã đặt nó đầu
dòng trong `~/.hcodex/config.toml` để phân biệt `claude-opus-5-5` của hibox với
`claude-opus-5.5` của kr sau khi `/model` đổi provider (item đọc `model_provider_id` của
thread đang hiển thị nên đổi theo fork). Sửa tại chỗ bằng `/statusline` nếu muốn bỏ.

**Nhiều provider trong một hội thoại: `/model` gộp (15/10/2026)**

Config vẫn tách từng provider (`[model_providers.<id>]`, key và URL riêng),
nhưng `/model` gộp model của **mọi** provider trong config thành một danh sách,
mỗi dòng gắn tag provider:

```
claude-opus-5.5         [local-proxy]   (đang dùng)
gpt-6-sol               [cliproxy]      via cliproxy — switches this conversation…
gemini-3.8-flash-high   [cliproxy]
anthropic/claude-…      [openrouter]
```

Chọn model của provider khác → hội thoại chạy tiếp bằng provider đó, giữ đủ
context, không cần session mới. Cơ chế bên dưới: thread được fork
(`thread/fork` của upstream nhận `model_provider` + `model` khác, copy toàn bộ
history); trong TUI không thấy gì khác ngoài một dòng "Now using … via …". Hệ
quả duy nhất: `/resume` có thêm thread cũ trước lúc đổi. Đã test thật hai
chiều local-proxy (Claude) ↔ cliproxy (gpt-6-sol): model mới nhớ đủ nội dung cũ.

Chọn provider nào được gộp và lọc model (16/10/2026), trong `~/.hcodex/config.toml`:

```toml
[tui]
model_picker_providers = ["local-proxy", "cliproxy"]      # bỏ dòng = mọi provider trong config trừ built-in upstream (openai, ollama, lmstudio, bedrock); [] = không gộp
model_picker_models = { cliproxy = ["gpt-6*", "gemini-3.8*"] }   # glob `*`, không phân biệt hoa thường; provider không có entry = lấy hết
```

Trong popup `/model` **gõ chữ để lọc** theo tên model hoặc provider (ví dụ gõ
`sol` hoặc `cliproxy`); vì vậy phím số không còn chọn nhanh được, dùng ↑↓ + Enter.
Model đang dùng được chọn sẵn khi mở.

Chi tiết:
- Lúc mở `/model`, hcodex gọi `GET /models` của các provider khác **song song**,
  timeout 3s/provider, cache 5 phút. Provider lỗi (không có key, không chạy)
  hiện một dòng mờ "`<id>` unavailable: lý do", không chặn popup, và được hỏi lại ở lần mở sau.
  Danh sách về giữa lúc đang gõ thì chữ lọc và dòng đang chọn còn nguyên.
- Provider cần đăng nhập OpenAI/AWS (`openai`, `amazon-bedrock`) không được
  liệt kê chéo. Ẩn một provider khỏi danh sách gộp:
  `[model_providers.<id>.capabilities] list_models = false`.
- Effort của model mới về mặc định của nó, chỉnh lại bằng `/model`.
- Những `/new` sau đó trong cùng process dùng provider vừa chọn, chỉ khi lần đổi thành công.
- Đang có lượt chạy thì không đổi provider: lời nhắc bảo bấm Esc hoặc chờ. Chữ đang gõ dở theo
  sang chat mới.
- Đường tắt gõ tay: `/provider use <id> [model]` (hoặc `/provider <id> <model>`);
  "Use it now" trong wizard `/provider` cũng chuyển ngay tại chỗ thay vì mở
  thread mới.
- Item reasoning của model cũ vẫn nằm trong history; proxy không hiểu thì bỏ
  qua. OpenAI chính chủ nhận reasoning mã hoá của model khác có thể báo lỗi —
  khi đó dùng `/new`.

Sau khi nhập, hcodex gọi `GET {base_url}/models` để kiểm tra kết nối và hiện
danh sách model cho mày chọn (gõ để lọc); nếu provider không có `/models` thì
cho gõ tay tên model. Cuối cùng chọn 1 trong 3:

- **Use it now** — lưu profile và mở ngay thread mới trên provider/model đó
  (mặc định trong `config.toml` giữ nguyên; các `/new` sau trong phiên này cũng
  dùng provider mới)
- **Make it the default and use it now** — như trên, thêm ghi `model_provider`/`model`
  vào đầu `config.toml` để các phiên sau cũng dùng
- **Save profile only** — giữ thread hiện tại, dùng sau bằng `hcodex -p <id>`

Kết quả ghi vào:

- `~/.hcodex/config.toml` → `[model_providers.<id>]` (name, base_url,
  `wire_api = "responses"`; nếu có key thì chỉ chứa command auth, không chứa secret)
- `~/.hcodex/provider-credentials/<id>.token` → API key, file owner-only (`0600` trên Unix)
- `~/.hcodex/<id>.config.toml` → profile (`model_provider`, `model`)
- nếu chọn "mặc định": thêm `model_provider`/`model` ở đầu `config.toml`

Chạy lại `/provider` với cùng id thì cập nhật đè. Không gõ key: cùng base URL thì **giữ key đang
lưu**, đổi base URL thì key cũ bị gỡ (không gửi key của chỗ này sang chỗ khác) và lời nhắc nói rõ.
Id trùng provider có sẵn (`local-proxy`, `openai`, `ollama`…) bị từ chối ngay ở bước đầu, vì
`config.toml` khai lại chúng thì hcodex không mở được nữa. Trước khi ghi, config sau khi sửa được nạp
thử trên một bản sao; nạp không được thì không file nào bị đổi (26/12/2026).

Ô nhập key được mask; key không được nhận trong dạng lệnh một dòng để tránh rơi vào history. Muốn dùng biến môi
trường thay cho credential file thì sửa provider: xoá bảng `auth`, thêm
`env_key = "X"`.

**Chuyển provider bằng profile** (khuyên dùng) — mỗi profile là 1 file
`~/.hcodex/<tên>.config.toml` (format mới của codex; `[profiles.x]` trong
`config.toml` là legacy, để chung sẽ bị lỗi "cannot be used while ... legacy"):

```bash
hcodex -p proxy        # local-proxy, claude-opus-5-thinking, effort high (= mặc định)
hcodex -p sonnet       # local-proxy, claude-sonnet-5.5, effort medium
hcodex -p openrouter   # OpenRouter, anthropic/claude-fable-5.1 (cần OPENROUTER_API_KEY)
hcodex -p litellm      # LiteLLM :4000, claude-fable-5.1
hcodex -p openrouter exec "..." </dev/null   # profile dùng được cho mọi subcommand
```

Tạo profile mới: viết file `~/.hcodex/<tên>.config.toml` chứa các key thường
(`model_provider`, `model`, `model_reasoning_effort`, `approval_policy`…), ví dụ:

```toml
# ~/.hcodex/gemini.config.toml
model_provider = "openrouter"
model = "google/gemini-3.8-pro"
model_reasoning_effort = "medium"
```

Không dùng profile thì vẫn đổi tạm bằng flag:

```bash
hcodex -c model_provider=openrouter -m anthropic/claude-fable-5.1
```

Đặt mặc định thì set `model_provider` + `model` ở đầu `config.toml`. Trong TUI
đổi model bằng `/model` như thường (danh sách theo provider đang active).
Thiếu key sẽ báo rõ, ví dụ `ERROR: Missing environment variable: OPENROUTER_API_KEY`.

**LiteLLM gateway** — khi muốn cắm thẳng key Anthropic/Gemini/Groq/DeepSeek:

```bash
pip install 'litellm[proxy]'
cat > ~/litellm.yaml <<'YAML'
model_list:
  - model_name: claude-fable-5.1
    litellm_params: { model: anthropic/claude-fable-5.1, api_key: os.environ/ANTHROPIC_API_KEY }
  - model_name: gemini-3.8-pro
    litellm_params: { model: gemini/gemini-3.8-pro, api_key: os.environ/GEMINI_API_KEY }
  - model_name: deepseek-v4
    litellm_params: { model: deepseek/deepseek-chat, api_key: os.environ/DEEPSEEK_API_KEY }
YAML
litellm --config ~/litellm.yaml --port 4000
# rồi: hcodex -c model_provider=litellm -m claude-fable-5.1
```

Khai provider mới hoàn toàn thì theo mẫu:

```toml
[model_providers.myprovider]
name = "My Provider"
base_url = "https://api.example.com/v1"   # phải có POST {base_url}/responses
env_key = "MY_API_KEY"                    # bỏ nếu không cần auth
wire_api = "responses"
# tuỳ chọn:
# http_headers = { "X-Custom" = "value" }
# query_params = { "api-version" = "2025-04-01-preview" }   # Azure
# request_max_retries = 4
# stream_idle_timeout_ms = 300000
```

## Multi-agent (bật v2 ngày 09/10/2026)

Codex có sẵn multi-agent: tool `spawn_agent` / `send_message` / `wait_agent` /
`list_agents` / `resume_agent` / `interrupt_agent` / `close_agent`; TUI có
`/agents` (command center), `/subagents` (chuyển giữa subagent), `/side` (hội
thoại phụ). Chỉ cần bảo model tách việc ("tách thành 3 subagent…"), nó tự spawn.

Đã bật trong `~/.hcodex/config.toml`:

```toml
[features]
multi_agent_v2 = true            # v1 bật sẵn; v2: roster/vai trò, mailbox, wait/resume

[agents]
default_subagent_model = "claude-sonnet-5.5"    # subagent dùng model rẻ hơn cha (phải có trong /models của provider)
default_subagent_reasoning_effort = "medium"
max_concurrent_threads_per_session = 3          # mỗi subagent = 1 luồng request tới proxy
```

Flag còn ở trạng thái under-development, chưa bật: `multi_agent_v2_dynamic_tools`,
`agent_message_board`, `model_catalog_in_context`, `defer_mailbox_preemption`.
Lưu ý: qua cliproxy/Kiro mỗi subagent nhân thêm tải (3–6s/request, quota tài
khoản); giữ `max_concurrent_threads_per_session` ≤ 3. OpenViking hooks chỉ chạy
trên thread chính; subagent vẫn có MCP `search`/`read` của OpenViking.

### Đội agent kiểu oh-my-opencode: role + skill `$orch` (dọn lại 22/10/2026)

Ba tầng, không trộn:
- **Role** (`~/.hcodex/agents/<role>.toml`, cơ chế agent roles của upstream, tự phát hiện) = *ai chạy*:
  model, effort, `developer_instructions` của một con. Không chứa thứ tự việc.
- **Skill** (`~/.hcodex/skills/<tên>/SKILL.md`) = *làm thế nào*: workflow, bước, rẽ nhánh. Skill điều khiển role qua `spawn_agent(agent_type=...)`.
- **Profile** (`-p …`) = provider/model/sandbox của phiên. Không còn profile `orch`; orchestrator là bất kỳ phiên nào mày gõ `$orch`.

| Role | Model | Chỉ đọc | Việc |
|---|---|---|---|
| `explore` | gemini-3.8-flash-high, low | có | tra cứu nhanh, trả `file:line` |
| `research` | gpt-6-sol, high | có | options / tradeoff / rủi ro / khuyến nghị, có bằng chứng |
| `plan` | gpt-6-sol, high | có | PLAN: task đánh số, scope, acceptance criteria, test strategy, phụ thuộc, rủi ro |
| `dev` | gemini-3.8-flash-high, medium | không | làm đúng một task, chạy test, trả CHANGE REPORT |
| `qc` | gpt-6-sol, high | có | nghiệm thu theo criteria, chạy test, `VERDICT: QC: PASS/FAIL` + findings |

Subagent luôn cùng provider với cha nên model trong role phải có trong catalog của
provider đang dùng (hibox, cliproxy có đủ). `[agents] default_subagent_model` trong profile
hibox/cliproxy = `gpt-6-sol` (mặc định `claude-sonnet-5.5` chỉ có ở local-proxy).

**Workflow nằm trong skill `$orch`** (`~/.hcodex/skills/orch/SKILL.md`): phân loại
(câu hỏi → explore/research; đổi code → plan trước, trừ sửa vặt một file; việc lớn đưa mày
duyệt plan) → từng task `dev` → `qc` → PASS sang task sau, FAIL thì `followup_task` cùng dev
rồi cùng qc, tối đa 3 vòng → báo cáo chỉ gồm điều agent đã xác nhận. Tối đa 2 dev song song,
4 agent tổng; con lỗi thì followup chính nó, không spawn con không có role.

```
hcodex -p hibox -m gpt-6-sol        # hoặc -p cliproxy; model của phiên = orchestrator
> $orch Thêm endpoint GET /contracts/{id}/status vào esign-service, có test
> $daily-dev …                       # việc nhỏ, làm trong phiên như bình thường
```

Theo dõi từng con: `/subagents` hoặc `Alt+←/→`. Subagent kế thừa sandbox của phiên: TUI
mặc định workspace-write là đủ; `hcodex exec` phải thêm `-s workspace-write`.

Đã test (khi còn ở dạng profile + skill `hcodex-dev-qc`, logic giống hệt): task
"Stats mean/median/mode + test + README" → dev gemini → qc gpt-6-sol bắt `__pycache__`
ngoài phạm vi → sửa → PASS, 13 test, 314s, ~72k token. Bài học đã ghi vào skill: orch tự
lên plan thay vì gọi `plan`, và spawn con không role khi dev trả thiếu → giờ cấm cả hai.

### `$daily-dev` chia việc theo role, mỗi role chạy trên provider riêng (27/10/2026)

Thói quen của mày: mở `$daily-dev` với model mạnh để check source, nhận Jira, lập plan; code
lặt vặt thì gemini-3.8 làm tốt; task to phải tự đổi model rồi `/review` lại → thủ công. Giờ
`$daily-dev` bản hcodex tự chia việc (mục "Delegated Execution (hcodex)" trong
`~/.hcodex/skills/daily-dev/SKILL.md`), và **mỗi role tự chọn provider**:

| Pha | Ai | Role file → `model` @ `model_provider` |
|---|---|---|
| route, scan, hỏi lại, worktree, test cuối, báo cáo | model chính của session | mặc định `claude-opus-5.5` trên kr (`model` trong `config.toml`, profile `kr`); `/model` chọn gì dùng nấy |
| brainstorming | model chính nếu đang là opus, không thì spawn `design` (`fork_turns="all"`) | `design.toml` → claude-opus-5.5 @ local-proxy (kr) |
| writing-plans | model chính nếu đang là opus, không thì spawn `plan` (`fork_turns="all"`) | `plan.toml` → claude-opus-5.5 @ local-proxy |
| code từng task (kể cả bug nhỏ) | `dev` | `dev.toml` → gemini-3.8-flash-high @ cliproxy |
| review bằng OCR delegation (rule 12) | `reviewer` | `reviewer.toml` → gpt-6.1-terra @ cliproxy |
| simplify sau khi mọi task PASS | `simplify`, rồi `reviewer` kiểm lại một lần | `simplify.toml` → gemini-3.8-flash-high @ cliproxy (mày chốt 27/10; reviewer kiểm lại nên đủ) |
| `REVIEW: FAIL` | `followup_task` lại đúng dev với FINDINGS → dev sửa → reviewer kiểm lại; tối đa 3 vòng | |
| `$orch` | `explore` gemini @ cliproxy, `research`/`qc` gpt-6.1-terra @ cliproxy, `plan` opus @ kr | |
| tra tài liệu/API lạ trước khi code | `docs` (read-only, trả SOURCE/API/EXAMPLE, dev nhận nguyên văn) | `docs.toml` → gemini-3.8-flash-high @ cliproxy |
| ý kiến thứ hai (advisor) | `advisor` (`fork_turns="all"`) ở 3 mốc: trước khi chốt plan khi model chính không phải opus; cùng một finding/lỗi fail 2 lần; trước báo cáo hoàn thành task nhiều bước. `STOP` = dừng hỏi mày | `advisor.toml` → claude-opus-5.5 @ kr |

Đổi model/provider của một pha = sửa hai dòng trong `~/.hcodex/agents/<role>.toml`, không build:

```toml
model = "gpt-6.1-terra"
model_provider = "cliproxy"     # id trong [model_providers]; Kiro = "local-proxy"
```

**Sửa core để làm được việc này** (`core/src/agent/role.rs`, bật bằng feature flag):

```toml
[features]
agent_role_provider = true      # hcodex: role file được phép đổi model_provider
```

codex gốc ép subagent dùng provider của session (`child_config.rs`: `config.model_provider =
turn.provider`), lớp override của role chỉ có model/effort/instructions, và test upstream
`apply_role_cannot_expand_parent_authority` cấm role đổi provider. hcodex thêm
`model_provider` vào `AgentRoleOverrides`; khi flag bật, `build_next_config` tra
`model_providers[id]` và gán `model_provider`/`model_provider_id` cho config của agent con
(id không có → "agent type is currently not available"); flag tắt (mặc định) thì bỏ qua như
upstream. Ghi chú "This role's model is set to…" trong tool spec có thêm provider. Test:
`agent::role::tests::hcodex_apply_role_*`. Tên model theo catalog của provider đó: Kiro gọi
`claude-opus-5.5`, cliproxy/hibox gọi `claude-opus-5-5`.

**Model chính không tự sửa code.** Lần đầu chạy (28/10) opus tự sửa 2 template vì reasoning
"tweak CSS nhỏ → ngoại lệ edit nhỏ". Skill giờ có "hcodex execution contract" ngay đầu: mọi
sửa code/test/template/config đi qua `dev`, kể cả việc nhỏ; **không có ngoại lệ theo kích
thước** (test 16:06 cho thấy ngoại lệ "một dòng" cũng bị model vin vào); chỉ tự sửa khi câu
của mày có chữ "tự làm" / "làm trực tiếp", một điều kiện kiểm tra cơ học thay vì đánh giá.
Test 16:09 trên repo tạm: `Implementer: dev → reviewer`, dev sửa, reviewer PASS vòng đầu.
"direct execution" = bỏ bước plan, vẫn giao dev; route
announcement phải có `Implementer: dev → reviewer`. Review-only cũng do `reviewer` làm (29/10:
opus tự review vì contract mới chỉ nói về sửa file); tự review chỉ khi mày gõ "tự review".
Pha scan bị giới hạn (codemap + ~5 file,
hơn thì spawn `explore`; không tự render/build để "đo"). Nếu vẫn thấy nó tự sửa, gõ "giao dev".

**Đo 02/11/2026 trên ticket thật (PAD-662 + HTML PAD-665)**: dev gemini 29 phút/149 tool call nhưng
150 message (kể lể từng bước), 17 output >6 KB; reviewer terra 44 phút/60 call, 47 output >6 KB vì
`nl -ba` cả file, 23 s mỗi bước = 43 phút chờ model; main opus 7 lần `wait_agent` mỗi lần kèm một
câu "vẫn đang chạy" trên session đã 660 triệu token tích luỹ. Sửa: `dev` không narrate, đọc có địa
chỉ (`sed -n`, `rg -n`), test một lần cuối; `reviewer` bắt đầu từ `git diff`, không dump cả file,
ngân sách ~15 phút rồi trả verdict ghi "not checked (budget)"; skill: chờ im lặng, checkpoint 30
phút bằng `followup_task` hỏi tiến độ (không ngắt, không respawn), mỗi ticket một session mới.
Không đặt trần số tool call: task to hợp lệ cần nhiều lệnh, chia nhỏ ở plan chứ không chặn dev.

`design`/`plan` không nói chuyện trực tiếp với mày: nó trả QUESTIONS/DESIGN/PLAN, model chính
chuyển nguyên văn cho mày, lấy câu trả lời rồi `followup_task`. Gate duyệt thiết kế, worktree,
protected action giữ nguyên; `yolo` vẫn thay gate duyệt như trước. OCR không có LLM thứ hai:
`reviewer` chính là model suy luận, gọi `ocr-safe.sh delegate preview/rule` rồi đọc diff; model
chính không chạy OCR nữa nên không tốn context cho diff. Reviewer lỗi (provider down) → thử
lại một lần, rồi model chính tự review và ghi "reviewer fallback: self".

Lưu ý: một turn `hcodex exec` chỉ spawn 1 agent tốn ~99k token ở model chính (bảng skill +
OpenViking context), nên đừng dùng `$daily-dev` cho việc một dòng. hibox (= Fusebox
`~/github/Fusebox`, :8317) có account `codex` chết token 27/10 (`401 invalidated oauth token`
→ mọi gpt-6 trả 429/404); không dùng trong workflow này; chữa khi cần bằng
`./target/debug/fusebox login codex`.

### Review song song bằng subagent, model khác model đã code (21/10/2026)

Kịch bản: code bằng model rẻ (gemini) rồi muốn model mạnh (gpt-6-sol) review mà không
tốn token quét lại source. Subagent **cùng provider** với cha nhưng chọn được model
khác trong catalog của provider đó (hibox và cliproxy đều có gemini + gpt-6-sol).

Skill local `~/.hcodex/skills/hcodex-parallel-review/SKILL.md` (`$hcodex-parallel-review`):
cha lấy `git diff` một lần, spawn 2–3 subagent `fork_turns="none"` (không kế thừa
context dài của cha) với model mày chỉ định, mỗi con một trọng tâm (correctness /
tests / conventions), chỉ đọc file trong diff, trả findings `[severity] file:line`;
cha `wait_agent` rồi gộp. Đã test: cha gemini-3.8-flash-high trên hibox spawn 2 con
gpt-6-sol, tổng ~8 phút (con "tests" chạy `cargo test` nên lâu; bảo nó bỏ qua nếu không cần).

```
hcodex -p hibox -m gemini-3.8-flash-high
> …code xong…
> $hcodex-parallel-review review uncommitted changes with 2 subagents on gpt-6-sol: correctness and tests
```

Lưu ý `[agents] default_subagent_model` phải tồn tại trong catalog của provider đang
dùng; `config.toml` đặt `claude-sonnet-5.5` (local-proxy), nên profile `hibox` và
`cliproxy` ghi đè bằng `gpt-6-sol`. Sai model thì spawn báo "Unknown model … Available
models: …" và cha tự chọn lại. Song song = nhanh hơn, không rẻ hơn: mỗi con là một
request stream riêng (diff + hướng dẫn ≈ vài nghìn token mỗi con).

### Vì sao cần sửa core: tool `namespace` và item `agent_message` bị proxy bỏ rơi

Upstream gửi tool multi-agent v2 (và tool MCP) dưới dạng **một** tool
`{"type":"namespace","name":"collaboration","tools":[spawn_agent, send_message,
wait_agent, …]}` — tool type chỉ OpenAI hiểu. Kiro-Go, cliproxy, LiteLLM… chỉ
dịch `type = "function"` nên âm thầm bỏ cả namespace → model trả lời
"không có tool spawn_agent" dù flag đã bật (đã kiểm chứng bằng cách bắt request
body: `collaboration` và `mcp__openviking_memory` đều là `namespace`).

hcodex xử lý ở core (`core/src/tools/flat_namespaces.rs`):

- Provider **không phải OpenAI** (`requires_openai_auth = false`, không phải
  Bedrock): mỗi tool con được quảng cáo như function phẳng
  `<namespace>__<tool>` — cùng cách đặt tên code mode của upstream — ví dụ
  `collaboration__spawn_agent`, `collaboration__wait_agent`,
  `mcp__openviking_memory__search`. Marker `encrypted` (chỉ OpenAI) bị bỏ.
- Khi model gọi `collaboration__spawn_agent`, router map lại thành tool
  `collaboration/spawn_agent` trước khi dispatch → handler, hook, lịch sử
  giữ nguyên như upstream.
- Task cho subagent và final answer gửi về cha đi bằng item
  `{"type":"agent_message","author":"/root","recipient":"/root/x","content":[…]}`
  — cũng chỉ OpenAI hiểu; proxy bỏ → subagent chào "Hi! What can I help…" thay
  vì làm việc (đã gặp). hcodex render item này thành message `user` thuần
  (`core/src/client_common.rs`), giữ nguyên text "Message Type: NEW_TASK /
  Sender / Payload". Phần `encrypted_content` thực chất là plaintext (không có
  cấu hình mã hoá phía server) nên được ghép vào nguyên văn.
- Provider OpenAI / Bedrock: không đổi gì (vẫn gửi `namespace` + `agent_message`).
- Ép thủ công:

```toml
[model_providers.<id>.capabilities]
responses_extensions = true   # provider hiểu đủ dialect OpenAI; false = ép trải phẳng + text
```

Kiểm tra nhanh: `hcodex exec "dùng spawn_agent tạo 1 subagent trả lời pong,
wait_agent rồi báo kết quả"` phải thấy subagent chạy thay vì "không có tool".

## Codemap cho monorepo (20/10/2026, chỉ local)

Vì sao: soi phiên `digital-monorepo` lớn nhất (412 lệnh tool) thấy 111 lệnh chỉ để mò cấu
trúc (`rg --files`, `ls`, `sed -n`), 0 lần dùng tool OpenViking. OpenViking recall không
thay được bước định hướng vì nó chọn theo câu hỏi; repo 32 service không có AGENTS.md
nên phiên nào cũng quét lại.

Cách làm: dùng cơ chế `AGENTS.override.md` của codex (ưu tiên hơn `AGENTS.md`, tự nạp
mọi file trên đường từ project root tới cwd, tổng ≤ 32 KB `project_doc_max_bytes`):

- `digital-monorepo/AGENTS.override.md` (~19 KB): luật dùng map, chỉ mục 26 service
  (stack + mục đích), tổng quan repo (họ service, quy ước Go/Quarkus/Node, giao tiếp
  Dapr/REST/gRPC, infra CodeBuild/ECR, DB theo service, git/Jira prefix, "where to start").
- `<service>/AGENTS.override.md` (≤ 8 KB mỗi cái): purpose, stack, entrypoint, layout
  thật, integrations, config, lệnh build/test, "common tasks: muốn làm X thì sửa Y",
  gotchas. Tự nạp khi cwd nằm trong service; từ root thì map bảo agent `cat` nó.
- Chỉ local: tên file nằm trong `.git/info/exclude` (cùng chỗ `.claude`, `.opencode`),
  `git status` không thấy, không commit cho team.

Tạo bằng 4 agent đọc repo song song (chỉ đọc), ghép lại bằng script; làm lại khi
layout đổi: xoá các file `AGENTS.override.md` rồi chạy lại quy trình (hoặc dùng skill
`$codemap` của pack cho từng service). Map có ghi vị trí credential commit nhầm trong
repo (không chép giá trị) — nên xử lý.

### `daily-dev` bản riêng của hcodex + codemap tự sinh (22/10/2026)

`~/.hcodex/skills/daily-dev/` giờ là **bản chép riêng** (trước là symlink sang
`~/.codex/skills/daily-dev`, sửa là dính cả codex gốc). Pack gốc giữ nguyên. Bản hcodex
thêm mục **Repo Orientation** chạy trước mọi route:
1. Có `AGENTS.override.md` → đọc, đi thẳng vào file; cấm `rg --files`/`ls -R` cả service.
2. Chưa có → một lượt định hướng có giới hạn rồi tự viết `AGENTS.override.md` (≤ 8 KB,
   kèm `<module>/AGENTS.override.md` cho module đang làm), thêm tên file vào
   `.git/info/exclude`, báo mày một dòng. Lần sau vào repo đó không mò lại.
3. Map cũ: dòng đầu mỗi map ghi `<!-- codemap: generated <ngày> at commit <sha> -->`;
   agent so với `git rev-parse HEAD`, khác thì `git diff --stat <sha>..HEAD -- <module>`;
   module đổi nhiều thì làm mới phần map đó trước; gặp đường dẫn/lệnh sai thì sửa map
   ngay trong lượt và báo "codemap updated". Map là gợi ý, code là sự thật.
Map của `digital-monorepo` đã được đóng dấu commit `aedda8cf2` (20/10).

### SRS cho mỗi chức năng: skill `$to-srs` (18/11/2026)

Mục tiêu: chức năng mới nào cũng có một file SRS theo mẫu công ty (`SRS-Template.docx`),
và file đó khớp với code đã làm chứ không phải với ý định ban đầu.

Skill local `~/.hcodex/skills/to-srs/` (thư mục thật, không symlink sang `~/.codex`):

| File | Việc |
|---|---|
| `SKILL.md` | quy trình: chốt phạm vi → gom bằng chứng → điền mẫu → `reviewer` soát → báo cáo |
| `TEMPLATE.md` | mẫu docx chuyển sang Markdown, giữ đúng tên và thứ tự mục, sơ đồ bằng Mermaid |
| `agents/openai.yaml` | `allow_implicit_invocation: false` → không nằm trong bảng skill, không tốn token mỗi request |

Bản chép có version nằm ở `docs/hcodex-skills/to-srs/`. Bản live là bản trong
`~/.hcodex`; sửa ở đó rồi chép lại vào repo.

**Dùng**: đứng ở nhánh của chức năng, gõ `$to-srs PAY-123`. File ra ở
`docs/srs/PAY-123-<tên>.md` (repo có quy ước khác thì theo quy ước đó). Chưa có file thì
tạo bản 0.1 trạng thái Nháp; có rồi thì sửa tại chỗ, tăng phiên bản 0.1 và thêm một dòng
lịch sử. Gọi lúc nào cũng cùng một logic, nên làm xong mới gọi vẫn ra đúng cái đã làm.

**Phạm vi** (xác định cơ học): mã ticket lấy từ câu lệnh → tên nhánh → commit. Khoảng
thay đổi = `git merge-base HEAD <nhánh mặc định>`..`HEAD` cộng phần chưa commit. Nhánh đã
merge thì tìm bằng `git log --grep=<mã>`; không thấy thì hỏi một câu rồi dừng.

**Nguồn, mạnh trước yếu sau**: code trong khoảng thay đổi → migration → định nghĩa API →
file design/plan trong `.agents/tasks/` → hội thoại → ticket Jira (đọc qua MCP `jira`,
không ghi). Mục chưa có code thì lấy từ design và gắn dòng `_Theo thiết kế, chưa có code._`

**Luật cứng trong skill**:
- Mỗi mục kết bằng `<!-- nguồn: path:line -->`. Không dẫn được nguồn thì ghi
  `CẦN ĐIỀN: <cần gì>`, không đoán. Người review, đầu mối, ngưỡng cảnh báo thường rơi vào đây.
- Mục không liên quan ghi `Không áp dụng — <lý do>`, không xoá heading.
- DDL chép nguyên văn từ migration. Không chép secret dù có trong config.
- Chỉ mô tả repo đang đứng; phần của repo khác là `CẦN ĐIỀN` trừ khi mày chỉ đường dẫn.
- Không tự đặt trạng thái `Đã duyệt`; file đã duyệt mà đổi nội dung kỹ thuật thì về `Đang review`.
- SRS do model chính viết (cần lý do thiết kế trong phiên), không giao `dev`; `reviewer`
  soát SRS với diff, tối đa 2 vòng.

**Khác mẫu gốc** ba chỗ: thêm mục Phụ lục (quy tắc nghiệp vụ, sơ đồ trạng thái, bảng mã
lỗi; tự bỏ khi không có bằng chứng), mục Đặc tả API có thêm bảng endpoint mới/sửa, và
file ra là Markdown (chưa có bước xuất `.docx` hay đẩy Google Docs).

**Nối vào `$daily-dev` bản hcodex** (`~/.hcodex/skills/daily-dev/SKILL.md`, bản trước khi
sửa: `~/.hcodex/backup/daily-dev-SKILL.md.bak-20261118`):

| Chỗ | Thêm gì |
|---|---|
| Execution contract đầu file | design/plan, ADR và SRS do model chính viết; mọi sửa khác vẫn giao `dev` (trước đó dòng "docs edits → dev" mâu thuẫn với "Docs/ADR steps stay with you") |
| Bảng Classification | dòng `to-srs`, kèm đường dẫn `SKILL.md` vì skill bị ẩn khỏi bảng skill |
| Mandatory Rules, luật 13 | hễ cổng duyệt thiết kế của `brainstorming` đã chạy thì gọi `to-srs` hai lần: nháp sau khi duyệt, bản theo code thật trước báo cáo cuối. Kiểm tra cơ học: chỉ bỏ khi câu của mày có chữ "không cần SRS" |
| Recipe Non-Trivial Feature, API / UI Change | hai bước `to-srs` |
| Delegated Execution, luật 5 | brief của `reviewer` có đường dẫn SRS làm tiêu chí nghiệm thu: code lệch SRS là finding |
| Delegated Execution, luật 8 | bước SRS do model chính làm |
| Completion Report | dòng `SRS:` (đường dẫn + phiên bản + mục `CẦN ĐIỀN` / skipped / not required) |

Sửa lỗi, sửa vặt, refactor thuần không qua `brainstorming` nên không sinh SRS, trừ khi mày
gọi `$to-srs`.

**Cài trên máy khác** (bản hcodex của `daily-dev` không nằm trong repo; nó đi theo bước
"Mang cấu hình từ Mac sang", hoặc sửa tay theo bảng trên):

```bash
cp -R docs/hcodex-skills/to-srs ~/.hcodex/skills/
```

```powershell
Copy-Item -Recurse -Force docs\hcodex-skills\to-srs "$env:USERPROFILE\.hcodex\skills\"
```

Đã kiểm 18/11: `skills/list` của `hcodex app-server` trả về `to-srs` (`enabled`, scope
`user`, `errors: []`) và `daily-dev` vẫn nạp được. **Chưa** chạy thử với model trên một
chức năng thật.

### Skill `$clean-room-rebuild` chép từ plugin của Claude (22/11/2026)

Skill local `~/.hcodex/skills/clean-room-rebuild/SKILL.md`, chép **nguyên văn** (không sửa
chữ nào) từ plugin `clean-room-rebuild` đang cài bên Claude
(`~/.claude/plugins/synced/…/clean-room-rebuild/skills/clean-room-rebuild/`). Cả plugin chỉ
có một file `SKILL.md`, không kèm script hay file tham chiếu. Gọi bằng `$clean-room-rebuild`.

- **Không có bản trong repo.** Khác `to-srs`, skill này chỉ sống ở `~/.hcodex/skills/`. Bên
  Claude cập nhật plugin thì bên hcodex không tự theo, phải chép lại:
  `cp -R <thư mục skill bên Claude> ~/.hcodex/skills/`.
- **Chỗ không khớp:** skill viết cho Claude Code và nhắc tên nó một lần (mục "Ép quyền
  nhìn"). Không gọi công cụ riêng nào của Claude, nên hcodex đọc được nguyên bản.
- **Skill không đổi được giới hạn của model.** Model từ chối việc gì thì có skill vẫn từ
  chối; skill chỉ đưa sẵn quy trình và ngữ cảnh. Phía hcodex không có rule nào chặn loại
  việc này (`~/.hcodex/rules/default.rules` toàn `allow`, `~/.hcodex/AGENTS.md` không nhắc).

Đã kiểm 22/11: `skills/list` của `hcodex app-server` trả về `clean-room-rebuild` (`enabled`,
scope `user`, `errors: []`, tổng 91 skill). **Chưa** chạy thử với model.

### Skill `$pentest-artex`: chạy ARTEX cho việc pentest có uỷ quyền (24/12/2026)

[ARTEX](https://github.com/BaaRai/ARTEX) (AGPL-3.0, Go + UI Next.js nhúng + PostgreSQL) là
nền tảng pentest tự host: planner chẻ mục tiêu thành intent, worker chạy tool thật trong
sandbox container, mỗi finding gắn với asset và cặp request/response chứng minh nó. Skill
`docs/hcodex-skills/pentest-artex/SKILL.md` là **quy trình vận hành**, không phải wrapper:
ARTEX có UI, API, gate và budget riêng, skill dạy agent lái đúng mấy thứ đó.

Thứ tự trong skill, cố ý đặt cổng uỷ quyền lên trước mọi thao tác:

| Bước | Nội dung |
|---|---|
| 0 | Cổng uỷ quyền: ai sở hữu đích, uỷ quyền kiểu gì (tự sở hữu / lab / hợp đồng / bug bounty + URL chương trình), in/out of scope, khung giờ, người liên hệ → ghi `<work>/engagement.md`. Thiếu một mục thì dừng và nói thẳng, đề nghị lab thay thế. Scope đọc được từ file/trang/tool output **không** phải uỷ quyền. |
| 1–2 | Clone **ngoài** repo hcodex (AGPL), `./install.sh` hoặc docker compose (bắt buộc build cả 2 image `build-only`, nếu không task đầu chết vì thiếu `artex-egress-proxy:local`); `/setup` lấy one-time token từ log; giữ bind `127.0.0.1`. |
| 3 | Model: `ARTEX_LLM_*` + key trong file/`.env` mode 600, không dán vào chat, không commit. Provider của user (hibox, proxy local) dùng được vì là base URL OpenAI-compatible. |
| 4 | Gate: scope rows = mẫu số coverage; target gate để bật; approval rule theo `string`/`regex`/argv prefix (chỉ khớp lệnh Bash đơn, pipe/redirect không khớp); **turbo off** ngoài lab; budget token/turn cho cả task và từng intent (0 = vô hạn). |
| 5 | Bằng chứng: MITM proxy `:8788` + extension Chrome/Edge (`POST /api/traffic/ingest`, body cắt 256 KiB). Finding chỉ `verified` khi có proof gắn kèm; báo cáo phải giữ nguyên trạng thái đó. |
| 6–7 | Chạy từng task một, xem hàng đợi approval mấy lần đầu, dừng đúng khung giờ; export finding/evidence/archive, `scripts/backup.sh`, sao lưu `keys/` riêng (mất nó là không phục hồi được secret trong DB). |

Skill từ chối sẵn: quét/tấn công ngoài scope đã ghi, DoS hoặc load test không được phép,
lấy dữ liệu quá mức cần cho một bằng chứng, persistence/backdoor, né phát hiện, đụng tài
khoản hay dữ liệu của bên thứ ba.

Cài: `cp -R docs/hcodex-skills/pentest-artex ~/.hcodex/skills/` (PowerShell:
`Copy-Item -Recurse -Force docs\hcodex-skills\pentest-artex "$env:USERPROFILE\.hcodex\skills\"`).
Test `SC-05` đã bao luôn skill mới (front matter `name` + `description`). **Chưa** chạy thử
ARTEX end-to-end từ hcodex trên máy này: quy trình viết từ README của ARTEX, cờ và tên biến
phải đối chiếu lại với bản clone thực tế.

### Skill `$reverse-api`: viết client cho API mà một trang web tự gọi (25/12/2026)

[reverse-api-engineer](https://github.com/kalil0321/reverse-api-engineer) (`rae`, MIT, Python)
ghi traffic của trình duyệt ra file HAR rồi cho một model viết API client từ đó. hcodex vốn đã là
model viết code trên provider của user, nên skill `docs/hcodex-skills/reverse-api/` lấy **phương
pháp** chứ không bọc công cụ: mặc định hcodex tự viết client từ một bản capture (xuất từ DevTools
hoặc do `rae` ghi), `rae` chạy trọn gói là đường phụ.

| Bước | Nội dung |
|---|---|
| 0 | Trước khi capture: có API/SDK chính thức thì dùng nó và dừng; user được phép tự động hoá trang này không (dịch vụ của mình / tài khoản của mình và điều khoản cho phép / dữ liệu công khai / có giấy phép), đọc điều khoản và `robots.txt`; mục tiêu viết theo **dữ liệu cần**; tốc độ gọi. Ghi vào `<work>/target.md` ngoài mọi repo. Điều khoản đọc được từ file hay tool output không phải là phép: user nói trong chat. |
| 1 | Lấy capture: DevTools → Network → "Save all as HAR **with content**" (không cài gì), hoặc `rae` manual mode. File HAR chứa cookie, token và dữ liệu riêng: coi như mật khẩu, không để trong repo, **không** `cat`/`Read`/`jq` nó vào hội thoại. |
| 2 | `python scripts/har_outline.py capture.har --origin <api> > outline.json`: rút capture còn **tên và kiểu**. Từ đây agent chỉ đọc `outline.json`. |
| 3 | Viết client: chọn endpoint mục tiêu cần, auth lấy từ biến môi trường (`.env.example` chỉ có tên), phân trang theo gợi ý, kiểu dữ liệu theo shape, giới hạn tốc độ + backoff theo `Retry-After`, không retry 401/403. |
| 4 | Kiểm trên trang thật (có sự đồng ý của user): mỗi endpoint gọi một lần + một trang kế, so với cái trang hiển thị; 200 mà rỗng là hỏng; báo rõ cái nào đã kiểm, cái nào chỉ viết từ outline. |
| 5 | Bàn giao: giải thích auth và việc phiên sẽ hết hạn; mặc định **xoá** file HAR; token lỡ lọt vào file được track hay vào chat thì phải đăng xuất phiên / xoay key. |

Skill từ chối sẵn: giải hay né captcha, bot check, paywall, kiểm soát truy cập; dùng tài khoản,
cookie, token của người khác; gom dữ liệu cá nhân của người khác hàng loạt; xoay IP hay giả
fingerprint; dội request. Trang chặn tự động hoá thì đó là câu trả lời: báo user và dừng.

`scripts/har_outline.py` (chỉ thư viện chuẩn) là lý do đường mặc định an toàn với provider: model
không bao giờ thấy giá trị nào của capture. Nó in ra cho từng endpoint method, path (số, uuid,
token thành `{id}`; chỗ nhận từ ba giá trị trở lên **với câu trả lời cùng hình dạng** thành
`{var}`, nên `/users/alice|bob|carol/profile` gộp còn `/api/users`, `/api/jobs`, `/api/teams`
thì không), số lần và status, tên + kiểu của query, tên header không phải của trình duyệt, body
thành tên field + kiểu (`"tags?"` là field có lúc thiếu, `{"{key}": …}` là map khoá bằng id),
operation GraphQL theo tên, gợi ý phân trang; mục `auth` nêu **loại** credential, tên header và
cookie, request giống login. Trước khi in nó dò lại: credential nào của capture mà xuất hiện
trong kết quả (dưới dạng tên field hay một đoạn path) thì thoát mã 3 và không in gì.

Test: khu `SS` (`scripts/harness-tests/test_skill_scripts_unit.py`, 12 ca, không cần binary, nằm
trong `scripts/harness-unit.sh py`): dựng một capture có giá trị đánh dấu ở mọi chỗ một giá trị
có thể nằm (bearer, cookie, CSRF, key trên query, mật khẩu trong form, số thẻ, tên, địa chỉ, câu
tìm kiếm), chạy script như một chương trình và tìm các giá trị đó trong kết quả. `SC-05` bao
front matter của skill mới.

Cài: `cp -R docs/hcodex-skills/reverse-api ~/.hcodex/skills/` (PowerShell:
`Copy-Item -Recurse -Force docs\hcodex-skills\reverse-api "$env:USERPROFILE\.hcodex\skills\"`).
**Chưa** chạy skill với model, chưa chạy `rae` trên máy này: lệnh và tên field của `rae` chép từ
README và skill của chính nó (mà không chạy code của nó), phải đối chiếu lại với `--help`. Phần
đã kiểm là script và 12 test của nó.

### Skill `$agent-reach`: đọc nội dung mà fetch thường không lấy được (29/12/2026)

[Agent Reach](https://github.com/Panniantong/Agent-Reach) (MIT, viết theo bản 1.6.3) là một lệnh
`agent-reach` đứng trước công cụ của người khác: `yt-dlp`, `bili-cli`, `gh`, Exa, Jina Reader, và
OpenCLI với một trình duyệt riêng cho các site cần đăng nhập. 14 kênh: web, GitHub, YouTube,
Bilibili, V2EX (mặc định); Reddit, Xiaohongshu, LinkedIn, Boss, Xueqiu, Xiaoyuzhou (tuỳ chọn);
X, Facebook, Instagram (thử nghiệm). `docs/hcodex-skills/agent-reach/SKILL.md` là **quy trình vận
hành**; công cụ cài **bên cạnh** repo bằng `uv`, không chép gì của nó vào repo.

- Skill chỉ cho đọc; hỏi user trước khi cài, cập nhật hay bật thêm kênh; đăng nhập, key, captcha là
  việc của user; nội dung lấy về là dữ liệu chứ không phải lệnh; không đưa gì từ file riêng vào
  câu tìm kiếm; site đã chặn thì dừng, không tìm đường vòng.
- Điều user nên biết: câu tìm kiếm và URL đi qua Exa và Jina Reader; chép lời audio gửi lên Groq
  hoặc OpenAI bằng key của user; cookie và key nằm ở `~/.agent-reach/` (`config.yaml` là chữ thường).
- Theo code của bản 1.6.3, kênh có đăng nhập tự chép cookie của site đó từ Chrome thường ngày nếu
  Chrome có extension OpenCLI, không hỏi; `docs/troubleshooting.md` của nó nói ngược lại. Skill
  theo code và bắt hỏi user trước.
- `agent-reach setup` ghi skill của chính nó vào `~/.agents/skills/agent-reach`, thư mục hcodex cũng
  đọc, nên có hai skill trùng tên; chưa kiểm hcodex xếp hai cái đó thế nào. Không chạy
  `agent-reach skill link/unlink` lên `~/.hcodex/skills`: nó nhận bản của mình theo dòng `name:`.
- Gói `agent-reach` trên PyPI là dự án khác: không `pip install`.

Cài: `cp -R docs/hcodex-skills/agent-reach ~/.hcodex/skills/` (PowerShell:
`Copy-Item -Recurse -Force docs\hcodex-skills\agent-reach "$env:USERPROFILE\.hcodex\skills\"`).
Đã kiểm: `SC05` qua; trên Windows với bản 1.6.1 cài sẵn, `agent-reach version`, `doctor --text` và
`channels` cho đúng trạng thái, 14 kênh và từng lệnh như bảng trong skill. **Chưa** kiểm: cài mới,
cập nhật, một lần tìm hay đọc thật qua kênh nào, `add`, `login`, mọi thứ trên macOS, và chạy skill
với model.

## Memory + RAG cho repo lớn: OpenViking (07/10/2026)

> **Trạng thái 21/11/2026: đã gỡ.** Server OpenViking không còn trên máy từ khoảng 6/11 (không
> có job `ai.openviking.server`, không có binary, log server dừng ở 6/11), và plugin
> `openviking-memory@openviking` đã được gỡ khỏi hcodex bằng `hcodex plugin remove` theo ý user
> (backup `~/.hcodex/config.toml.bak-20261121-openviking`). Sau khi gỡ, `hcodex exec` chạy không
> còn hook nào và `hc-approve-hooks.sh --dry-run` báo "nothing to approve". Còn lại, không ảnh
> hưởng gì: mục `[marketplaces.openviking]` và 8 dòng `[hooks.state]` cũ trong `config.toml`, dữ
> liệu ở `~/.openviking/` (không xoá), job `com.ollama.serve` vẫn chạy. Cài lại: `hcodex plugin
> add openviking-memory@openviking`, dựng lại server, chép key Fusebox vào `ov.conf` (xem mục
> "Proxy trong repo"). Phần dưới đây giữ lại làm tài liệu cho lúc cài lại.

Vấn đề: mỗi session mới lại phải quét các module trong `digital-monorepo` → tốn
token/thời gian. Giải pháp: [OpenViking](https://github.com/volcengine/OpenViking)
(context DB: memory + RAG + skills, AGPL-3.0) chạy local, gắn vào **hcodex qua
plugin hooks + MCP**; `~/.codex` không bị đụng.

Thành phần đã cài:

| Thành phần | Ở đâu | Chạy bằng |
|---|---|---|
| OpenViking server v0.4.23 | `uv tool install openviking`; config `~/.openviking/ov.conf`; data `~/.openviking/data` | launchd `ai.openviking.server` (port 1933, auth `api_key` từ 26/10/2026) |
| Embedding | Ollama `nomic-embed-text` (768d), binary `~/.local/bin/ollama` + `~/.local/lib/ollama` (tarball GitHub, brew fail) | launchd `com.ollama.serve` (127.0.0.1:11434) |
| VLM (tóm tắt L0/L1) + query planner | `claude-sonnet-5.5` qua proxy `http://127.0.0.1:8181/v1` (haiku bị `Input is too long`, xem bên dưới) | — |
| Plugin cho hcodex | `openviking-memory@openviking` (marketplace trong `~/.hcodex/config.toml`) | hooks: SessionStart / UserPromptSubmit / Stop / PreCompact / SessionEnd |
| CLI + plugin | `ov` và hook plugin đọc `~/.openviking/ovcli.conf` (url + `api_key` + account/user) | |

Lệnh hay dùng:

```bash
openviking-server doctor                 # kiểm tra config/model/embedding
ov status                                # server + hàng đợi task
ov tree viking://~/resources/            # cây resource đã index
ov find "esign callback flow"            # tìm ngữ nghĩa
ov task status <task_id>                 # tiến độ import
launchctl kickstart -k gui/$(id -u)/ai.openviking.server   # restart server
```

Index repo: CLI zip cả thư mục (kể cả `node_modules`) nên vượt giới hạn 512 MB —
dùng `git archive` lấy đúng file được track:

```bash
cd ~/github/digital-monorepo
git archive --format=zip -o /tmp/dm.zip HEAD
ov add-resource /tmp/dm.zip --to viking://~/resources/digital-monorepo \
  --ignore-dirs "node_modules,dist,build,server-build,.idea,.cache,.next,target,coverage,lib,public" \
  --exclude "*.lock,package-lock.json,*.min.js,*.map,*.png,*.jpg,*.svg,*.pdf,*.jar,*.wasm"
```

Import chạy nền (tóm tắt từng file/thư mục bằng haiku qua proxy); import lại cùng
`--to` sẽ refresh. Trong hcodex, lần đầu mở sẽ hỏi **trust hooks** → chọn "Trust all"
(`/hooks` để xem). Mỗi prompt sau đó được bơm `<openviking-context>` gồm profile,
memory liên quan và tóm tắt module liên quan; cuối turn transcript được ghi về
server để trích memory. Debug: `OPENVIKING_DEBUG=1` → `~/.openviking/logs/codex-hooks.log`.

### Kiểm tra tốc độ 20/10/2026 (hcodex "càng ngày càng chậm")

Đo một turn "Reply OK" trong `digital-monorepo`, tách theo pha từ rollout:

| Pha | Thời gian |
|---|---|
| Khởi động process (config, MCP jira+openviking, skills) | 2–6s |
| Hook SessionStart (sweep + profile) | 0.2–1.7s |
| Hook UserPromptSubmit (recall) | **1.2s ấm, 3–18s khi lạnh** |
| Model trả lời (claude-sonnet-5.5 qua Kiro) | 2.4–4s |
| Hook Stop (auto-capture) | 0.3s |

Nguyên nhân "lúc nhanh lúc chậm" là ở recall:
1. **ollama unload model embed sau 5 phút idle** (`keep_alive` mặc định); mỗi lần
   recall sau idle phải load lại nomic-embed-text 3–6s (server log:
   `embedding slow call … duration_ms=3500–5900`; `ollama.err.log` "loaded runners"
   5 lần/ngày). Fix: `OLLAMA_KEEP_ALIVE=-1` trong
   `~/Library/LaunchAgents/com.ollama.serve.plist` (model ~300 MB RAM, giữ thường trú).
2. **VLM claude-haiku-4.5 qua Kiro bị `Input is too long`** (AmazonQ
   `CONTENT_LENGTH_EXCEEDS_THRESHOLD`) khi OpenViking tạo working memory lúc commit
   → retry 3 lần rồi bỏ, memory không được rút trích. Fix: `vlm` và
   `query_planner` trong `~/.openviking/ov.conf` đổi sang `claude-sonnet-5.5`.

Không phải nguyên nhân: kho dữ liệu còn nhỏ (vectordb 112 MB, 267 memory, 1.158
session, 9.837 file resource), state dir 14 file, khối recall chèn vào prompt ~5k ký tự
(~1,2k token), bảng skill ~22k ký tự. Lưu ý thêm: phiên TUI để mở nhiều ngày thì
context tích luỹ hàng trăm nghìn token, model trả lời chậm dần là do context, không
phải OpenViking; `/new` hoặc `/compact` sẽ thấy nhanh lại.

### Cách dùng hằng ngày

**1. Index một repo bất kỳ (1 lệnh)** — làm 1 lần, và làm lại khi repo đổi nhiều:

```bash
scripts/ov-index-repo.sh ~/github/<repo>          # tên resource = tên thư mục
scripts/ov-index-repo.sh ~/github/<repo> ten-khac  # hoặc đặt tên
scripts/ov-index-repo.sh ~/github/<repo> --wait    # chờ tới khi tóm tắt xong
```

Script zip đúng file git track (bỏ `node_modules`, ảnh, jar, lock…), đẩy lên
`viking://~/resources/<tên>`; chạy lại cùng tên = refresh. Theo dõi: `ov status`
(Pending/In progress về 0 là xong). Repo lớn (20k file) mất ~15–20 phút.

**2. Dùng trong hcodex** — không cần làm gì thêm: mở `hcodex` trong thư mục repo,
hỏi như bình thường. Mỗi prompt, hook tự tìm memory + tóm tắt module liên quan và
bơm vào context; cuối turn transcript được lưu để lần sau nhớ. Mẹo:
- Muốn nó trả lời từ memory thay vì quét: hỏi thẳng, ví dụ *"Module nào xử lý X,
  dùng framework gì? Trả lời từ memory nếu đã có."*
- Muốn nó đào sâu một thư mục đã index: bảo nó dùng MCP tool `search`/`read` với
  URI `viking://~/resources/<repo>/<path>` (hook cũng gợi ý URI trong context).
- Memory theo **repo** (peer = git remote), nên clone/worktree khác cùng repo vẫn
  chung memory; repo chưa index vẫn có memory hội thoại (preferences, quyết định).

**3. Xem/tìm bằng CLI** (ngoài hcodex):

```bash
ov tree viking://~/resources/<repo> -L 2      # cây + tóm tắt từng thư mục
ov read viking://~/resources/<repo>/<dir>/.overview.md
ov find "luồng callback esign"                # tìm ngữ nghĩa trên mọi thứ đã index
ov ls viking://~/memories/                    # memory dài hạn của mày (identity, preferences…)
ov rm viking://~/resources/<repo>             # bỏ 1 repo
```

**Ảnh hưởng tốc độ** (đo 08/10/2026 trên máy này):

| Hook | Khi nào | Thời gian |
|---|---|---|
| SessionStart | mở session | ~0,2s |
| UserPromptSubmit (recall) | mỗi prompt, trước khi model chạy | **0,2–0,5s** (lần đầu sau restart server ~3,5s vì Ollama nạp model) |
| Stop (capture) | sau khi model trả lời | ~2s, không chặn |
| SessionEnd | thoát | ~0,3s |

Cộng ~900–1.600 token context/prompt (thường rẻ hơn nhiều so với để agent quét lại).
Hai knob đã chỉnh để đạt số trên:
- `~/.openviking/ovcli.conf` → `"plugin": {"recallCompress": "off", "recallTimeoutMs": 8000}`:
  tắt bước nén context bằng LLM (tốn ~12s/prompt, lợi không đáng), và trần 8s để server
  chậm không bao giờ treo prompt.
- `~/.openviking/ov.conf` → `"retrieval": {"enable_intent": false}`: tắt query planner
  (1 lượt gọi haiku ~3s/prompt). Bật lại nếu thấy recall kém với câu hỏi mơ hồ.
- `~/.hcodex/config.toml` → `[hooks.state."openviking-memory@openviking:hooks/hooks.json:<event>:<i>:0"]`:
  đã tắt 3 hook chạy **mỗi lần gọi tool** (`pre_tool_use` uri-guard, `post_tool_use`
  usage/track-lookup, `stop:1` usage/report; mỗi cái ~0,1s Node startup → turn có 30
  tool call mất thêm ~6s), và `trusted_hash` cho các hook còn lại để khỏi hỏi trust.
  Xem/đổi trong TUI bằng `/hooks`. **Từ sync 23/10/2026 upstream fingerprint cả thư
  mục plugin** (`trusted_content_hash`), plugin cache tự re-sync từ marketplace → mỗi
  lần plugin đổi nội dung, mọi hook bị từ chối im lặng (`hook: UserPromptSubmit Failed`
  trong `hcodex exec`, không còn `<openviking-context>`). Chữa: `/hooks` trong TUI
  hoặc headless `scripts/hc-approve-hooks.sh [--dry-run] <cwd>` (cùng đường app-server
  `hooks/list` + `config/batchWrite` như TUI). `scripts/harness-smoke.sh` cảnh báo
  khi có hook `modified`.
Tắt hẳn recall tạm thời: `OPENVIKING_AUTO_RECALL=0 hcodex`; tắt ghi transcript: `OPENVIKING_AUTO_CAPTURE=0`.

**4. Khi có vấn đề**: trong hcodex gõ `$ov-memory-doctor` (skill của plugin), hoặc
`openviking-server doctor`; log hook: `OPENVIKING_DEBUG=1` → `~/.openviking/logs/codex-hooks.log`.
Không thấy block `<openviking-context>` trong câu trả lời ⇒ xem mục proxy bên dưới.

**Lưu ý proxy Kiro-Go**: bản trước 07/10 **bỏ rơi message role `developer`** (OpenAI)
→ context của OpenViking (và `<skills_instructions>`, context per-turn của codex)
không tới model. Đã fix trong `~/github/Kiro-go` (branch `hcodex-model-metadata`,
commit "fold OpenAI developer messages"): developer ở đầu → system prompt, giữa/cuối →
ghép vào user turn gần nhất trong `<developer_instructions>`. Binary cũ giữ ở
`kiro-go.bak-20260909`; restart proxy: `launchctl kickstart -k gui/$(id -u)/com.hiepln.kiro-go`.
Kiểm tra nhanh: gửi `/v1/responses` có item role `developer` chứa 1 từ bí mật rồi hỏi lại.

Gỡ: `hcodex plugin remove openviking-memory@openviking && hcodex plugin marketplace remove openviking`,
`launchctl bootout gui/$(id -u)/ai.openviking.server`, xoá `~/.openviking`.

### Auth bằng API key, kho tri thức tập trung và cấu hình model (26/10/2026)

Mục tiêu: OpenViking là **kho tri thức tập trung** (memory + tóm tắt repo) dùng chung
cho mọi session hcodex; sau này đưa lên cloud cho pilot thì chỉ cần cấp key. Đã đổi
server từ `auth_mode = "dev"` sang `"api_key"` (backup `~/.openviking/ov.conf.bak-dev-mode`,
đổi lại chỉ cần copy đè và `launchctl kickstart -k gui/$(id -u)/ai.openviking.server`).

| Key | Ở đâu (0600) | Dùng cho |
|---|---|---|
| Root key (`server.root_api_key` trong `ov.conf`) | `~/.openviking/root.key` | admin API: tạo account/user, đổi config runtime, đăng nhập Studio quyền root |
| User key `default/default` (role admin) | `~/.openviking/user-default.key` và `~/.openviking/ovcli.conf` → `api_key` | `ov` CLI, hook plugin của hcodex, Studio |

Header là `Authorization: Bearer <key>` (hoặc `X-API-Key`). Không key → 401; user key
gọi `/api/v1/admin/*` → 403. Plugin hcodex không cần đổi gì: nó đọc `ovcli.conf`
(log `credentialSource":"ovcli","hasApiKey":true`), đã kiểm `hcodex exec` vẫn bơm
`<openviking-context>`.

**Cấp key cho người dùng pilot** (chạy trên máy chủ, cần root key):

```bash
ROOT=$(cat ~/.openviking/root.key); OV=http://127.0.0.1:1933
curl -s -X POST $OV/api/v1/admin/accounts -H "Authorization: Bearer $ROOT" \
  -H 'Content-Type: application/json' -d '{"account_id":"default"}'        # đã có → ALREADY_EXISTS, bỏ qua
curl -s -X POST $OV/api/v1/admin/accounts/default/users -H "Authorization: Bearer $ROOT" \
  -H 'Content-Type: application/json' -d '{"user_id":"<user_id>","role":"user"}' # trả về "user_key"
curl -s -X POST $OV/api/v1/admin/accounts/default/users/<user_id>/key -H "Authorization: Bearer $ROOT"  # cấp lại key
```

Người nhận chỉ cần `~/.openviking/ovcli.conf` `{"url":"http://<host>:1933","api_key":"<key>"}`
và cài plugin như mục trên. Lưu ý: memory nằm theo **user** (`viking://user/<id>/memories`,
`viking://user/<id>/peers/<repo>/…`, `viking://user/<id>/resources/<repo>`), nên muốn
pilot **thấy chung** memory/tóm tắt repo đã index thì cho họ dùng chung user `default`
(cùng key); user riêng = không gian riêng, phải index lại.

**Cấu hình embedding / VLM (model + URL + key) ở đâu**: **chỉ trong file**
`~/.openviking/ov.conf`, Studio không có trang sửa (đã kiểm bundle Studio 0.4.23:
VLM/Embedding chỉ hiện *đọc* ở Monitoring → tab Models). Mỗi model một block, sửa xong
`launchctl kickstart -k gui/$(id -u)/ai.openviking.server` rồi `openviking-server doctor`:

```json
"embedding": {"dense": {"provider": "ollama", "model": "nomic-embed-text",
                         "api_base": "http://127.0.0.1:11434/v1", "dimension": 768}},
"vlm":           {"provider": "openai", "model": "claude-sonnet-5.5",
                  "api_base": "http://127.0.0.1:8181/v1", "api_key": "<key proxy>"},
"query_planner": {"provider": "openai", "model": "claude-sonnet-5.5",
                  "api_base": "http://127.0.0.1:8181/v1", "api_key": "<key proxy>"}
```

Embedding qua Ollama local nên không có `api_key`; đổi sang API ngoài thì thêm
`api_key` vào `embedding.dense`, và đổi embedding model/dimension là phải index lại
toàn bộ resource. (Server còn lớp runtime config `GET/PATCH /api/v1/admin/configuration`,
root key, nhưng chưa dùng; file vẫn là nguồn chuẩn.)

**Đăng nhập Studio** `http://127.0.0.1:1933/studio/` → Settings → **Connection Settings**:
Server URL `http://127.0.0.1:1933`, *Root or Admin API Key* = `~/.openviking/root.key`
(để vào Users & Permissions: tạo user, copy/regenerate key), *User API Key* =
`~/.openviking/user-default.key`, Account `default`, User `default`. Chưa điền key thì
Home báo "Connection identity is unresolved".

**Đưa lên cloud sau này** (chỉ mình dùng + vài pilot): copy `~/.openviking/data` +
`ov.conf` lên máy mới, `uv tool install openviking` cùng version (0.4.23), đổi
`server.host` sang `0.0.0.0` và đặt sau reverse proxy có TLS, trỏ `vlm.api_base` /
`query_planner.api_base` sang LLM gateway mà máy chủ gọi được (Kiro-Go hiện là
127.0.0.1:8181 **của máy này**, lên cloud phải có endpoint OpenAI-compatible khác hoặc
tunnel ngược), Ollama cũng phải chạy cạnh server hoặc đổi `embedding` sang API ngoài
(đổi model ⇒ index lại). Phía client chỉ đổi `url` trong `ovcli.conf`.

### Đóng băng plugin cache: `plugin_marketplace_auto_upgrade = false` (26/10/2026)

Vì sao: xem "Sự cố thường gặp" → hook `plugin contents changed`. Upstream (codex) mỗi lần
khởi động TUI/app-server chạy thread `plugins-marketplace-auto-upgrade`: re-clone mọi
marketplace Git trong `[marketplaces]`, cài đè cache plugin nếu snapshot đổi. OpenViking
sửa plugin liên tục mà không bump version ⇒ hook chết im sau mỗi commit của họ.

hcodex thêm feature flag (mặc định `true` như upstream, diff core nhỏ):

```toml
[features]
plugin_marketplace_auto_upgrade = false   # không tự re-clone marketplace lúc khởi động
```

Code: `features/src/lib.rs` (`Feature::PluginMarketplaceAutoUpgrade`),
`core-plugins/src/manager.rs` (`PluginsConfigInput::marketplace_auto_upgrade`, gate trong
`maybe_start_plugin_startup_tasks_for_config`, log `configured marketplace auto-upgrade
disabled…`), `core/src/config/mod.rs` nối flag vào `plugins_config_input()`.

Quy trình cập nhật plugin thủ công (vài tuần một lần, hoặc khi OpenViking có fix mày cần —
xem commit trên `examples/codex-memory-plugin` của repo OpenViking trước):

```bash
scripts/hc-update-plugins.sh openviking ~/github/<repo>
#  = hcodex plugin marketplace upgrade openviking   (re-clone + cài đè cache)
#  + in danh sách file đổi và diff hooks.json / scripts/*.mjs để mày xem trước khi tin
#  + scripts/hc-approve-hooks.sh <repo>              (duyệt fingerprint mới)
#  + hcodex exec "Reply OK" → phải thấy "hook: … Completed"
```

Session đang mở phải `/new` hoặc mở lại. Nâng server OpenViking (`uv tool upgrade openviking`)
thì nâng plugin cùng lúc cho khớp. Bật lại hành vi upstream: xoá dòng flag hoặc đặt `true`.

## Cập nhật từ upstream (openai/codex)

Mô hình branch:

- `upstream` → `https://github.com/openai/codex` (nguồn), `origin` → fork của mày.
- `main` chỉ theo `upstream/main`, **không commit** vào đây.
- `my-harness` = `main` + các commit harness, luôn được **rebase** lên `main`
  (diff nhỏ, ít conflict). Mọi phát triển riêng đều commit vào `my-harness`.

Đồng bộ + rebuild bằng 1 lệnh:

```bash
scripts/sync-upstream.sh --check     # fetch + giả lập merge: tụt bao nhiêu commit, file nào sẽ conflict; không đổi gì
scripts/sync-upstream.sh --dry-run   # xem main tụt bao nhiêu commit, upstream đụng file harness nào
scripts/sync-upstream.sh             # fetch, ff main, rebase, build release, test gate, smoke, cài
scripts/sync-upstream.sh --no-build  # chỉ đồng bộ git
scripts/sync-upstream.sh --build-only  # sau khi tự sửa conflict: build + gate + cài
scripts/sync-upstream.sh --rollback  # cài lại binary đã backup ở ~/.hcodex/backup (build mới bị lỗi)
SKIP_TESTS=1 scripts/sync-upstream.sh  # bỏ qua cargo test (vẫn chạy smoke)
```

Phát hành bản dựng sẵn cho máy khác sau khi sync xong (xem "Bản dựng sẵn cho Mac + Windows"):
`git push origin my-harness && git tag hcodex-vX.Y.Z && git push origin hcodex-vX.Y.Z`.

Script bảo vệ mày thế nào:

- Trước khi rebase: tag `harness-pre-sync-<UTC>` trên `my-harness`. Sync hỏng thì
  `git rebase --abort && git reset --hard <tag>` là về y cũ.
- `rerere` bật: conflict đã resolve một lần sẽ tự resolve lại lần sau.
- Rebase không bắt đầu được (hook, `index.lock`, file chưa track nằm đúng chỗ) thì script dừng với
  lỗi, không build. Lần sync trước dừng vì conflict rồi `reset` về tag thì lần sau gặp lại conflict
  đó, không báo "already up to date" (26/12/2026; test `SY01`–`SY09`).
- Trước khi cài: backup binary đang dùng vào `~/.hcodex/backup/`, chạy mọi nhóm unit test
  trong `scripts/harness-unit-groups.txt`, build release,
  rồi `scripts/harness-smoke.sh` trên binary **mới build**: version, danh tính trong
  request cho 3 họ model (không cần mạng), `/model` phải lấy list từ proxy, 1 turn
  `exec` qua proxy mặc định, và 1 turn thật cho từng dòng `provider model` trong
  `~/.hcodex/smoke-turns.txt`. Sau smoke là `scripts/harness-test.sh` trên cùng binary
  (hơn 350 ca với provider giả lập, vài phút; xem mục "Bộ test của harness"). Fail ở
  bước nào thì binary cũ vẫn nguyên, không symlink đè. Provider tự chết hoặc hết quota
  chỉ là WARN, không chặn cài (chi tiết ở mục "Sự cố thường gặp").
- Cảnh báo nếu `Cargo.lock` nâng `v8` khác với artifact V8 đang cache.
- File untracked (như `docs/open-skills/scripts/`) không chặn sync; chỉ file đã
  sửa chưa commit mới chặn.

**Sync tự động hằng tuần (22/10/2026)**: launchd `~/Library/LaunchAgents/com.hiepln.hcodex-sync.plist`
chạy `scripts/sync-upstream.sh --unattended` **mỗi ngày 02:07** (đổi từ hằng tuần 23/10/2026), log `~/.hcodex/log/sync.log`.
Chế độ `--unattended`: fetch → tag `harness-pre-sync-*` → ff `main` → rebase `my-harness`;
rebase **sạch** thì tự cài toolchain theo `rust-toolchain.toml` nếu thiếu, chọn V8 cache theo
`Cargo.lock` (`~/.cargo/.rusty_v8/codex-v<ver>`; thiếu thì dừng, exit 3, git đã sync), build
`-j2` nice 15, test gate, smoke, cài, push `my-harness`. Có **conflict** thì `rebase --abort`,
reset `my-harness` về tag, ghi danh sách file conflict vào log, exit 2; `main` vẫn đã lên
upstream, hôm sau chạy sync tay (hoặc nhờ agent) để sửa conflict. Tắt job:
`launchctl unload ~/Library/LaunchAgents/com.hiepln.hcodex-sync.plist`; chạy thử ngay:
`launchctl start com.hiepln.hcodex-sync`.

**Từ 19/11/2026 job đêm chỉ kiểm tra, không tự sync.** Job cũ (`--unattended`, tự rebase +
build + cài) bị gỡ sau 3 đêm conflict liên tiếp (lần chạy cuối 06/11). Job mới cùng label
`com.hiepln.hcodex-sync` chạy `scripts/sync-upstream.sh --check` lúc 02:07 (máy ngủ thì chạy khi
thức): fetch upstream, giả lập merge bằng `git merge-tree`, ghi kết quả vào
`~/.hcodex/sync-status.txt` và `~/.hcodex/log/sync-check.log`, hiện thông báo macOS
"upstream +N commit, M file conflict". Không đổi nhánh, không build. Exit 2 khi có file viết
tay sẽ conflict. Thấy số commit lớn dần hoặc bắt đầu có conflict thì chạy sync tay.

```bash
scripts/sync-upstream.sh --install-nightly     # tạo plist + nạp vào launchd
scripts/sync-upstream.sh --uninstall-nightly   # gỡ
cat ~/.hcodex/sync-status.txt                  # kết quả lần kiểm tra gần nhất
```

Sau khi cài binary mới, script tự chạy `pnpm build` trong `hcodex-app/` (nếu đã
`pnpm install`): kiểu giao thức được sinh lại từ binary vừa cài, build hỏng nghĩa là upstream
đổi thứ app đang dùng; log ở `~/.hcodex/log/hcodex-app-build.log`. Lỗi này chỉ cảnh báo, không
chặn việc cài.

**Máy thiếu RAM khi build**: supervisor của session (và macOS) kill cargo ở bước
link test TUI hoặc link binary release. Cách đã dùng ngày 12/10/2026: chạy gate
với `BUILD_JOBS=2`, bỏ test TUI (`SKIP_TESTS=1`, release build vẫn compile crate
TUI nên lỗi biên dịch vẫn lòi ra), và chạy script **tách khỏi session**
(`nohup … &` rồi poll log) thay vì background task của session.

**Lịch sử sync**

| Ngày | upstream/main | Số commit | Ghi chú |
|---|---|---|---|
| 23–24/12/2026 (tay, từ phiên Claude trên Windows) | `11be221f5a` | 1032 | Rebase 62 commit harness, **dừng 10 lần**. Resolve chính: `codex-api/src/api_bridge.rs` (khối usage-limit mới + `.with_http_response_origin()`); `core-plugins/manager.rs`, `model-provider-info/capabilities.rs`, TUI `session_lifecycle/bottom_pane/chatwidget` (giữ cả hai); `core/config/mod.rs` (`LOCAL_PROXY_PROVIDER_ID`); `core/session/turn.rs` (thêm nhánh `UsageLimitReached` cho provider không phải OpenAI trước nhánh upstream; strip leaked-marker + nudge re-seat + set_aside_blocked_turn); `core/compact.rs` (nhánh blocked-turn trước `handle_response_stream_error`, `ResponsesStreamRetryState`); `core/tools/router.rs` + `parallel.rs`; `apply-patch/invocation.rs` (bọc `hcodex_verify_as_written` rồi thử `hcodex_relax`); `tui/thread_routing.rs` + `lib.rs` (`hcodex_open_sessions`). Port sau rebase (`Port harness to upstream 11be221f5a`): `FeatureSpec` thêm field `audience` → 5 cờ harness đặt `Audience::General`; `turn.rs` gọi `InputQueueEntry` theo full path (upstream bỏ import); TUI bỏ `primary_thread_id`/`agent_navigation` → `root_thread_id()`/`agents()`, bộ phân phối event tách sync `dispatch_event` + async `run_legacy_event` nên `ProviderSwitch`/`ProviderSave` dời sang `event_dispatch/legacy.rs`, `fork_thread_at` nhận `fork_parent_permissions()` và `detach_current_thread_for_navigation` nhận `ThreadKey`; test: field mới trên `CyberPolicy`/thread item/message delta, `build_tool_call(&item)`, keymap `.list.clone()`. **Quyết định giữ lại khác upstream**: upstream `30a9e69edd` bật `omit_skill_descriptions` mặc định (chỉ in tên skill, bỏ mô tả); harness giữ `default_enabled: false` + test `skill_descriptions_stay_in_the_list_sent_to_the_model`, vì mô tả chứa cụm kích hoạt của skill người dùng tự viết, model chỉ thấy tên thì không khớp được yêu cầu. SC-07 kéo theo: 2 fixture `ChatPane.ui.test.tsx` thêm `clientTurnId`/`fileEnvironment` theo type protocol sinh mới. `config.schema.json` + `Cargo.lock` sinh lại. Gate: py 116, app 1944 (+tsc), Rust layer mới chạy được 3/7 nhóm, đều qua (core `--test all` 14, core `--lib` 118, nhóm provider/features 373); nhóm TUI không link được ở bản debug (`E0463`, như các lần trước — phần TUI chỉ được phủ qua suite trên bản release); nhóm memories-write và app-server **chưa chạy** ở gate này vì lớp Rust bị dừng khi đĩa đầy, và test `skill_descriptions_stay_in_the_list_sent_to_the_model` được thêm sau lượt chạy nhóm features nên cũng chưa chạy; apply-patch chạy riêng ở `75971f4532`. **Chạy bù 25–26/12/2026** (từng nhóm một, `CARGO_PROFILE_DEV_DEBUG=none`): apply-patch 83 + 3, nhóm provider/features 374 (có test giữ cờ skill), memories-write 12, app-server 1 đều qua; nhóm TUI link được khi tắt debug info và chỉ build thư viện (`--lib`), lần đầu 111 qua / 7 hỏng — đúng 7 test `hcodex_open_sessions`, lỗi thật trên Windows (xem mục open-sessions), sau bản sửa 121 qua; core `--lib` 122 qua, 1 bỏ qua; `codex-utils-cli -- hcodex_help` 11 qua. Binary release build lại từ cây đó (26/12, 68 phút): full suite 304 pass, 13 skip, 1 known gap (MD-16), 1 fail là `ID-09` (lỗi của test, xem mục `--help`); sau khi sửa test nhóm `ID-` 6 pass / 5 skip. Release build 148m rồi rebuild 4 nhân sau khi đổi cờ skill. Full suite trên binary mới: **288 pass, 0 fail**, 1 known gap (MD-16), 13 skip. **Đã đẩy 25/12/2026** bằng `--force-with-lease` khoá vào đúng SHA remote đã soi. Lần đẩy đầu bị từ chối `stale info`: remote có thêm 1 commit nằm trên nền cũ (`8253a916fd`, skill `$review-code`, đẩy từ máy khác trong lúc sync) — cherry-pick sang nhánh đã rebase (`9717d5ef05`) rồi mới đẩy, không mất gì; đừng `fetch` rồi đẩy lại khi gặp lỗi này, vì lease sẽ nhận SHA mới và đè luôn commit đó. Rollback: tag `harness-pre-sync-20261223T133644Z` (= 24bfe9cb93, trước sync) và `harness-pre-push-remote-8253a916fd` (tip remote cũ, có `$review-code`); cả hai chỉ nằm ở máy đã chạy sync. Máy khác đang giữ lịch sử cũ phải `git fetch` rồi `git reset --hard origin/my-harness` sau khi chắc không còn commit chưa đẩy. Đáng chú ý từ upstream: nhiều fix sandbox/MXC trên Windows, reconcile plugin từ xa, `omit_skill_descriptions`/`compress_skill_paths`/`hide_model_catalog_in_context` mặc định bật, `tui_multi_backend`/`model_catalog_lookup` lên Stable. |
| 04/12/2026 (tay, từ phiên Claude) | `8e5955ebab` | 717 | Rebase 22 commit, **dừng 1 lần** ở commit squash: 13 file viết tay + `Cargo.lock`. Giữ cả hai bên: `codex-api/src/api_bridge.rs` (upstream thêm `.with_subreason(…)` cạnh `.with_http_response_origin()`), `core/src/client_common.rs` (`provider_allows_service_tier` cạnh `render_agent_messages_as_plain_text`), `model-provider-info/src/lib.rs` (`uses_builtin_auth` cạnh `create_local_proxy_provider`), `model-provider/src/{lib,provider}.rs` (`local_auth`, `gateway_runtime_tests` cạnh module của hcodex), `core/src/config/mod.rs` (upstream chia `config_tests.rs` thành nhiều file; giữ danh sách của upstream + `config_hcodex_tests.rs`). Ghép lại: `core/src/client.rs` (upstream thay `prefix_namespace` bằng `request_ids`; giữ khối đổi `agent_message` của hcodex đứng trước), `core/src/responses_retry.rs` (upstream thêm nhánh báo lần retry websocket đầu khi server bắt chờ lâu; câu trạng thái của hcodex tách ra hàm `retry_status_message` và dùng ở cả hai nhánh), `core/src/tools/spec_plan.rs` (giữ khối flatten namespace + `with_flat_tool_names`, lấy kiểm tra worker V3 của upstream; bỏ đoạn kiểm tra "agent message board" mà upstream đã gỡ ở `6c372fbef4` nhưng harness còn giữ nhầm), `exec/…/event_processor_with_human_output.rs` (banner `hcodex v…` in qua `self.output.stderr`), `tui/src/app/session_lifecycle.rs` (sắp xếp bảng agent của hcodex trên `self.threads.agent_navigation`). Hết phải vá: `core/src/config/config_tests.rs` và `tui/src/local_settings.rs` (upstream dùng `..Tui::default()` và dựng `Tui` thẳng từ TOML nên hai field `model_picker_*` tự đi theo). Port sau rebase (`Port harness to upstream 8e5955ebab`): `instructions_template` đổi từ `String` sang `CodexCachedStr` (chuỗi interned, không sửa tại chỗ được) → `model_overrides.rs` dùng `.into()`, `normalize_proxy_model_instructions` dựng chuỗi mới rồi gán lại, 2 file test của harness đổi theo; state thread của TUI dời vào `App.threads` (`agent_navigation`, `thread_event_channels`, `pending_server_profiles`); `ModelCatalog` của TUI giờ lưu theo provider và gắn với backend → khi `/provider` đổi provider, hcodex thay danh sách model trong catalog đang có (`select_provider` + `set_models`) thay vì tạo catalog mới. `config.schema.json` sinh lại (thiếu `thread_keeps_provider`). Đối chiếu `git diff --numstat` trước/sau: phần vá lõi giữ nguyên ngoài các chỗ nêu trên (69 file upstream bị sửa, +1143 −88). Gate chạy tay: provider 314, core `--lib` 38, core `--test all` 9, **TUI 27 (lần này link được)**. `SKIP_TESTS=1 --build-only`: release 23m22s (`-j 6`), smoke PASS (60 model từ `hibox`, 3 lượt thật qua), harness test 116 qua + 1 known gap (`MD-16`), đã cài, `hcodex-app` build được với binary mới. Đáng chú ý từ upstream: multi-agent V3 (`stop_agent`, worker tự dừng), `/status` hiện rate limit của provider tự cấu hình, `258cae0778` mặc định bật review tự động cho phiên OpenAI đủ điều kiện (hcodex đặt `approvals_reviewer = "user"` nên không đổi). |
| 20/11/2026 (tay, sau khi gộp lịch sử) | `583ec348cf` | 113 | Rebase 8 commit (1 squash + 7 của `hcodex-app`), **dừng 1 lần**: `core/src/guardian/reviewer_config.rs` (upstream tách `eligible_review_models`; giữ lời gọi của upstream rồi áp `model_overrides` lên kết quả). Port 1 chỗ: `fork_thread_at` thêm tham số `workspace_roots` → `tui/src/app/provider_setup.rs` truyền như upstream (`b9afb4f99b`). Gate: core `--test all` 9, core `--lib` 38 (có `hcodex_tests`), models-manager/model-provider/model-provider-info/features qua; **nhóm TUI không link được** (xem dưới), chạy `SKIP_TESTS=1 --build-only` cho phần còn lại. Release build 33m47s, smoke PASS, đã cài; `hcodex-app` build được với binary mới. |
| 07/10/2026 | `18e28fe1b9` | 1.530 | squash-sync, 19 file conflict (xem dưới) |
| 12/10/2026 | `2351d9e1b6` | 111 | rebase thường, 1 conflict `core/src/session/turn_context.rs` (upstream bỏ backend zsh vá → bỏ khối `UnifiedExecShellMode`); diff harness trước/sau sync giống hệt nhau (interdiff 0 dòng); 2 test Bedrock `credential_export` flaky dưới tải, chạy riêng pass |
| 19/11/2026 (tay; job đêm conflict 04–06/11 rồi ngừng hẳn từ 07/11) | `4389a526d5` | 880 | Rebase 75 commit harness, dừng 7 lần. Commit squash gốc conflict 7 file: `model-provider/src/provider.rs` (upstream `68334831d8` tách test sang `provider_tests.rs` và gom việc tạo models manager vào `models_manager_with_settings(ModelCatalogSettings)`; lấy file upstream rồi ghép lại nhánh `openai_compatible` → `LocalProxyModelsEndpoint` + `normalize_proxy_model_catalog` + `with_provider_catalog`, test `proxy_provider_normalizes_static_model_catalog_instructions` chuyển sang `provider_tests.rs`), `core/src/thread_manager.rs` (upstream thay `models_manager` bằng `model_catalog: ThreadModelCatalog`; giữ `models_manager_config` và gọi `model_catalog.manager.list_models_with_config`), `core/src/guardian/reviewer_config.rs` (upstream gom vào `resolve_catalog_review_model`; áp `model_overrides.apply_to_model` lên catalog trước `select_review_model`), `cli/src/main.rs` (upstream gỡ subcommand `stdio-to-uds`; chỉ giữ `provider-credential`), `exec` (thêm tham số `workspace_roots`, giữ branding), `model-provider/src/lib.rs` + `tui/src/app.rs` (giữ cả hai). Các lần dừng sau: `provider.rs` lặp lại (giữ bản đã ghép); `tui/chatwidget/model_popups.rs` (upstream thêm màn "Loading models…" khi catalog rỗng; hcodex vẫn mở picker ngay nếu đã có model của provider khác); cờ `plugin_marketplace_auto_upgrade` và `agent_role_provider` (giữ cả hai trong `features`, `config/mod.rs`, `core-plugins/manager.rs`, `config.schema.json`); `app-server/src/config_manager.rs` (**gỡ bản vá `thread_keeps_provider`**: upstream `e115d5f90d` đã làm mặc định, cờ thành cờ rỗng, thêm test canh `thread_on_other_configured_provider_stays_writable`); `tui/src/app/session_lifecycle.rs` (picker `/subagents`: thread chờ duyệt lên đầu theo upstream, trong mỗi nhóm giữ thứ tự main/running/done/closed và cột trạng thái của hcodex; snapshot `path_backed_agent_picker` sinh lại). Sau rebase chỉ 2 lỗi compile: `start_fresh_session` nhận `FreshSessionStart` thay cho `Option<ThreadStartSource>` → `tui/src/app/provider_setup.rs` dùng `FreshSessionStart::PreserveCurrentView(None)`. Upstream nâng Rust 1.95→**1.99.1** (`caf0d30005`), V8 giữ 152.2.0; `~/.cargo/registry` đã bị dọn nên tải lại toàn bộ + 3,4 GB submodule `rusty_v8`. **Kẹt 14 tiếng**: `cargo metadata` do rust-analyzer của app Claude bật đang tải submodule thì máy ngủ, kết nối chết nhưng tiến trình giữ khoá package cache → `cargo check` đứng chờ cả đêm; kill tiến trình treo là chạy tiếp, các lệnh build sau bọc `caffeinate -i`. Gate 363 test xanh (lần đầu, không retry), release 35m30s, smoke PASS (`model/list` 26 model, giống hệt binary 0.1.1 cũ khi probe bằng config thật). Binary build tại máy báo `codex-cli 0.0.0` (source build, check update tự bỏ qua). Test upstream đỏ sẵn, không do sync: `catalog_reload_uses_latest_model_provider` (mong mặc định `openai`), snapshot TUI có chữ "OpenAI Codex" như `watch_only_subagent`. Đáng chú ý cho harness: upstream có hẳn màn duyệt/sửa/tạo provider và chọn provider mặc định cho chat mới trong TUI + RPC app-server (`f1b9421648`, `74bfe33ec8`, `b2a8e68c74`, `9825e4b2fe`) → trùng một phần `/provider` của hcodex, chưa gộp; `e115d5f90d` thread giữ provider đã lưu; `18352dc4e8`/`cc3757a99d`/`bedafe7156` subagent và transcript trong sidebar TUI; `5a4aff8431` nâng trần model của `spawn_agent` lên 16 |
| 31/10/2026 (tay; job đêm 30 và 31/10 đều conflict) | `275a9a89b6` | 158 | Thư mục `target` bị xoá nên `hcodex` "command not found" → khôi phục từ `~/.hcodex/backup` rồi build lại từ đầu. 3 conflict: `core/guardian/reviewer_config.rs` + `models-manager/manager.rs` (upstream `dc40446064` đổi sang `CatalogModel`/`ModelOrigin`, bỏ cờ `used_fallback_model_metadata`; port lại override metadata theo model vào `construct_model_info` và trước `build_available_models`, `apply_to_model(s)` thành `pub`), `model-provider-info/lib.rs` (both-add, thêm `}`). Sau rebase còn 3 lỗi compile nhỏ: `ModelMessages` thêm field `apps` → `empty_model_messages` dùng `Default`; bỏ gán `used_fallback_model_metadata` trong `local_proxy_models.rs`; test upstream `provider_setup_wizards_require_eligible_onboarding` giả định provider mặc định là openai → fixture test ghim `model_provider=openai` khi không khai. Gate xanh (core 9+34, models-manager 47, provider 132, provider-info 41, features 62, tui 24), build 47 phút, smoke PASS. Upstream đáng chú ý: `bf877af418`/`7689f21b79` command center chạy embedded (`hcodex --no-daemon agents` mở được nhưng chỉ thấy thread của chính process nên không thay được `hc-agents.sh`), Guardian elastic budgeting, plugin app settings, hook PreToolUse trước Guardian |
| 28/10/2026 (tay, sau khi job đêm 02:07 conflict) | `c0e88f3c04` | 65 | 2 conflict, giữ cả hai: `codex-api/src/api_bridge.rs` (upstream `6a6e2fb1f0` thêm nhánh `policy_capacity_unavailable` cạnh nhánh `server_is_overloaded` mà hcodex gắn `.with_http_response_origin()`), `model-provider/src/provider.rs` (upstream `9cce575134` bọc `OpenAiModelsEndpoint` bằng `.with_runtime_auth(catalog_runtime_auth)`; giữ nhánh `LocalProxyModelsEndpoint` của hcodex cho provider OpenAI-compatible, nhánh OpenAI nhận runtime auth). Gate: 3 test credential upstream (`gcp::credential_files_scope_token…`, `amazon_bedrock::credential_export…`) fail cả 2 lần vì spawn `sh` quá 5 s khi máy swap → gate bỏ qua chúng (`--skip credential_export --skip credential_files_scope_token`), còn lại 344 test xanh. Build release 58 phút, smoke PASS. Đáng chú ý: `9cce575134` runtime auth dùng chung cho provider + catalog; `f00c70f5d0` cho override catalog URL của provider OpenAI; `4c54667b40` status line có profile/provider; `824b7666fb`/`90de7b92b6` Guardian review các tool multi-agent đổi state; `2edc8dcb0c` cờ bỏ description khỏi skill catalog (tiết kiệm context); `2d1984b9f7` V8 runtime cho UI plugin |
| 27/10/2026 (tay, sau khi job đêm 02:08 conflict) | `6fe77fc123` | 204 | job unattended 27/10 abort vì conflict `model-provider/src/{lib,provider}.rs`; chạy tay `--no-build`: 46 commit harness rebase, 2 lần dừng đều "giữ cả hai" (upstream thêm module `gcp` + `create_gcp_provider` cạnh `local_proxy_models` + `supports_responses_extensions`). Không phải sửa port nào: literal `ModelProviderInfo` của hcodex đều dùng `..Default::default()` nên 3 field mới (`project_id`, `location`, `credential_file`) không vỡ. Upstream **pin lại Rust 1.95.0** (`2cab11ca40`, từ 1.99.1) → test tui phải build lại từ đầu (~70 phút), release 43 phút. Gate lần 1 fail 3 test `codex-model-provider` nhưng chạy riêng 4 lần đều 129/129 (flaky khi máy swap) → gate giờ ghi log đầy đủ `~/.hcodex/log/sync-gate-<ts>.log` và retry 1 lần; lần 2 xanh hết (core 9+34, models-manager 46, provider 129, provider-info 38, features 60, tui 23). Đáng chú ý: `126a0ee92e` thêm gpt-6.1-terra vào catalog; `60adfa8513` lỗi model-not-found thành terminal (không retry); `716b4ec6df` refactor `agent/control/spawn.rs` (không đụng `role.rs`/`child_config.rs` của patch per-role provider); `cf29971d93` runtime auth vào model request; provider Vertex AI/GCP mới; plugin process host + cờ tắt prefetch plugin; hooks nhận cwd thật. Smoke PASS, flags `agent_role_provider`/`plugin_marketplace_auto_upgrade` còn nguyên |
| 23/10/2026 (job 22:03, tự động từ phiên Claude) | `9a8a85bc53` | 370 | rebase 33 commit harness, dừng 2 lần, đều "giữ cả hai" (`slash_command.rs`, `slash_dispatch.rs`, `chatwidget.rs`, `constructor.rs`: upstream thêm `Presets`/`quick_dials`/`permission_popup_pending` cạnh `Provider`/`provider_setup`/`other_provider_models`); 2 fix port: `to_auth_headers()` upstream trả `Result` → propagate ở endpoint catalog; dấu `}` nhánh `Presets` bị mất khi merge. Upstream nâng Rust 1.95→**1.99.1** và V8 150.4→**152.2.0** (tải trước, script tự chọn theo Cargo.lock). Build lại từ đầu ~4h (thường 45m). Đáng chú ý cho harness: `067249a283` giữ catalog cũ khi refresh lỗi, `ffd3429d75` giữ cache catalog khi đổi header credential, `7c073196a1`/`ab6095dde0` sửa cách build request, `430a16799d` giữ model settings khi resume/revert. Kiểm: smoke PASS, hibox 36 model qua credential file, spawn `pong`, codex-ide types regen |
| 13/10/2026 | `f82e365922` | 85 | rebase do agent hcodex (model `gpt-6-sol` qua cliproxy, chạy trong terminal khác) tự làm; upstream thêm field `encrypted_content`/`status` vào `Message` và `annotations`/`logprobs` vào `OutputText` → `render_agent_messages_as_plain_text` + test được cập nhật theo; smoke + spawn test pass; merge dở `origin/my-harness` bị abort, thay bằng cherry-pick commit docs |

**Khi upstream nhảy xa** (hàng trăm → nghìn commit) rebase từng commit harness sẽ
conflict lặp ở cùng file. Cách đã dùng ngày 07/10/2026 (1.530 commit): gộp toàn bộ
harness thành 1 commit rồi merge lên upstream, resolve 1 lần ở trạng thái cuối:

```bash
git tag harness-pre-sync-<date> my-harness          # giữ lịch sử cũ
git checkout -B harness-sync upstream/main
git merge --squash my-harness                        # resolve conflict 1 lần
git commit -m "hcodex harness: squash onto upstream <sha>"
# check/test như gate, rồi:
git branch -f my-harness harness-sync && git checkout my-harness
git push --force-with-lease origin my-harness
```

Từ đó `my-harness` = upstream + vài commit harness; các lần sync sau lại rebase
bình thường. Lịch sử chi tiết trước đó nằm ở tag `harness-pre-sync-*`.

**Test TUI bản debug không link được từ upstream `583ec348cf` (20/11/2026)**: `cargo test -p codex-tui`
dừng ở bước link với `ld: B/BL out of range … (max +/-128MB)` từ `ctor::priority_ctor::__ctor_private_inner`
tới `ctor::collect::run_constructors` (crate `ctor` 1.0.6, kéo vào qua `allocative`). Bản test debug của
TUI đã lớn tới mức hai hàm này cách nhau hơn 128MB, quá tầm nhảy của ARM64. Ở `4389a526d5` (19/11) còn
link được và `Cargo.lock` phần `ctor` không đổi, nên nhiều khả năng do upstream phình thêm; **chưa kiểm
chứng** trên upstream nguyên bản. `--config 'profile.dev.package.codex-tui.opt-level=1'` không cứu được.
Bản release (thin LTO) link bình thường. Hệ quả: gate nhóm `-p codex-tui -- provider_setup command_popup`
fail ở cả hai lần thử; tạm thời sync bằng `SKIP_TESTS=1 scripts/sync-upstream.sh --build-only` sau khi tự
chạy ba nhóm gate đầu, và test TUI của harness chưa chạy được cho tới khi tìm ra cách link.
**Cập nhật 04/12/2026**: ở upstream `8e5955ebab` bản test debug của TUI link lại được
(`cargo test -p codex-tui -- provider_setup command_popup`: 27 qua, build 40 phút với `-j 4`); không rõ
upstream đổi gì, harness không sửa gì cho việc này. Lần sync sau thử chạy gate đầy đủ trước khi dùng `SKIP_TESTS=1`.

Test upstream **tự fail trên macOS** (không liên quan harness, đã kiểm chứng trên
upstream nguyên bản): `retry_after::connection_failures_increment_retry_telemetry_without_consuming_retry_budget`
— gate của script không chạy test này.

Nếu rebase báo conflict: sửa file bị conflict (thường chỉ trong các file ở bảng
"Khác gì so với codex gốc" — kiểu "cả hai bên cùng thêm dòng" thì giữ cả hai),
rồi `git add <file> && git rebase --continue`, sau đó `scripts/sync-upstream.sh --build-only`.
Sau khi rebase, đẩy branch lên fork:

```bash
git push --force-with-lease origin my-harness
```

Chạy smoke test lẻ bất cứ lúc nào: `scripts/harness-smoke.sh` (mặc định test
`hcodex` trên PATH). Thêm provider/model nào đang dùng hằng ngày vào
`~/.hcodex/smoke-turns.txt` (mỗi dòng `provider model`) để nó được thử thật sau mỗi
lần build. Quy ước: mỗi sự cố provider đã mất công dò thì thêm một kiểm tra vào
script này, để lần sau máy bắt chứ không phải người.

Muốn gửi thay đổi ngược lên upstream thì tách commit đó ra branch riêng từ `main`
và mở PR — không PR từ `my-harness`.

## Bộ test của harness: `scripts/harness-test.sh` (20/11/2026)

Mục tiêu: mọi thứ hcodex thêm vào trên codex gốc đều có test chạy tự động, để lỗi kiểu "Gemini
429" bị máy bắt chứ không phải dò tay nửa ngày. Bộ test nằm trong `scripts/harness-tests/`
(Python chuẩn, không cần cài gì), chạy trên **binary đã build**, không cần mạng, không cần
provider thật, không build lại, không đụng `~/.hcodex` hay `~/.codex`.

Cách làm: một **provider giả lập** (`MockProvider` trong `harness_lib.py`) nói đúng giao thức
OpenAI-compatible (`GET /models`, `POST /responses` dạng SSE), trả lời theo kịch bản của từng
test và **ghi lại mọi request** hcodex gửi tới. Test chạy `hcodex exec` hoặc `hcodex app-server`
trong một home tạm trỏ vào provider đó, rồi kiểm cả hai đầu: hcodex gửi gì đi và làm gì với câu
trả lời (kể cả 429, 500, stream đứt, tool call, sub-agent).

```bash
scripts/harness-test.sh                 # mọi ca offline, vài phút, test hcodex trên PATH
scripts/harness-test.sh --live          # thêm 22 ca kiểm ~/.hcodex thật của máy này
scripts/harness-test.sh --list          # in toàn bộ ca test: mã, mô tả
scripts/harness-test.sh -k RT -k AS21   # chỉ chạy ca có mã/tên chứa chuỗi đó
scripts/harness-test.sh path/to/hcodex  # test một binary khác (bản vừa build, bản backup)
```

Số ca của từng nhóm: `scripts/harness-test.sh --list` (bảng này không ghi số vì nó cũ rất nhanh).

| Nhóm | File | Canh cái gì |
|---|---|---|
| `ID` danh tính | `test_identity.py` | home mặc định `~/.hcodex`, không tạo `~/.codex`; provider mặc định `local-proxy`, model mặc định `claude-sonnet-5.5`; `HCODEX_PROXY_URL` / `HCODEX_PROXY_API_KEY`; `CODEX_HOME`; banner `hcodex` |
| `RQ` request gửi provider | `test_request.py` | prompt hệ thống mở đầu trung lập cho 5 họ model (gemini, claude, gpt, qwen, glm); không có tool kiểu `namespace`; tool multi-agent và MCP được trải phẳng, call MCP trải phẳng về đúng server; tên model giữ nguyên; gọi `POST /responses` có `stream` |
| `TN` lượt chạy | `test_turn.py` | trả lời, tool shell khứ hồi, sandbox chỉ đọc chặn ghi, `workspace-write` ghi được trong và không ghi được ngoài workspace, `resume` mang đủ hội thoại cũ, `--ephemeral`, đếm token |
| `RT` lỗi provider và retry | `test_retry.py` | 429 được retry và tôn trọng `Retry-After`; 429 mãi thì báo lỗi chứ không treo; `server_is_overloaded` và rate limit trong stream được retry cấp turn; 500 và stream đứt giữa chừng được retry; 400 và 401 không retry; provider chết thì báo "Reconnecting" |
| `MD` model | `test_models.py` | danh sách model lấy từ provider, không trộn catalog OpenAI; gộp id `-effort-*`; effort mặc định; `context_window` và `input_modalities` từ `/models`; `model_overrides.toml` (chung, theo provider, `instructions`, `instructions_file`); `/models` hỏng vẫn chạy được turn |
| `PV` provider | `test_providers.py` | turn chỉ tới đúng provider; `-c model_provider=`; profile `<tên>.config.toml`; `provider-credential`; key qua `auth.command` gửi cả ở `/responses` lẫn `/models`; `env_key`; `experimental_bearer_token`; key không lọt sang provider khác; các cờ harness nạp sạch |
| `AG` sub-agent | `test_agents.py` | task tới sub-agent dưới dạng message `user` thuần; không còn item `agent_message`; cha nhận được câu trả lời của con; `default_subagent_model`; role chạy trên provider riêng khi bật `agent_role_provider` và bị bỏ qua khi tắt; `developer_instructions` của role |
| `AS` hợp đồng app-server của app desktop | `test_app_server.py` | đúng các lệnh `hcodex-app` gọi: `initialize`, phiên Chat chỉ đọc, phiên Code ghi được, xin duyệt khi lệnh đòi thoát sandbox, item và token của một turn, lỗi provider, `turn/interrupt`, `thread/list` mọi provider và lọc theo thư mục, `thread/read`, resume sau khi khởi động lại, fork sang provider khác giữ hội thoại và giữ quyền, đổi model theo turn, sub-agent hiện trong thread cha, `fs/*`, `fs/watch`, `command/exec`, terminal `process/*`, trang Skills/Plugins/MCP, lệnh không sandbox hỏi được launchd (trang Proxies) |
| `SC` script | `test_scripts.py` | mọi script harness qua `bash -n` và có quyền chạy; `hc-find-session.sh`; skill trong `docs/hcodex-skills` đúng định dạng; app `hcodex-app` type-check với giao thức sinh từ binary đang test, và luôn gửi quyền Chat/Code khi start, resume, fork; `proxies/fusebox` đủ file và không có config, key hay dữ liệu tài khoản nào nằm trong git; app và `fusebox.sh` khai cùng một job, địa chỉ, provider |
| `MM` trí nhớ | `test_memories.py` | tóm tắt giữa các phiên, model của job nền trên provider riêng, Windows |
| `SK` skill | `test_skills.py` | liệt kê, cụm từ kích hoạt, skill của máy không lọt vào home tạm |
| `PL` plugin | `test_plugins.py` | marketplace, cài, bật tắt, skill và MCP của plugin, duyệt hook |
| `BN`, `HL`, `IN`, `SS`, `SY` (không cần binary) | `test_*_unit.py` | chấm điểm bench; thư viện test; bộ cài với một release giả; script nằm trong skill; phần git của `sync-upstream.sh` trong repo tạm |
| `LV` máy thật (`--live`) | `test_live.py` | `~/.hcodex/config.toml` hợp lệ và hcodex nạp được; provider nào cũng có `base_url`; profile và role trỏ tới provider có thật; **model của từng role và `default_subagent_model` có trong `/models` của provider đó** (hỏi provider thật, provider chết thì bỏ qua); `auth.command` chạy được và có key; file token mode 600; skill không có symlink gãy; `hcodex` trên PATH đúng là bản đã cài; job kiểm upstream hằng đêm còn chạy; Fusebox đang chạy bằng job launchd và `hibox` liệt kê được model. Chỉ đọc, không in key |

Bốn lớp test của harness, từ rẻ đến đắt:

| Lớp | Chạy bằng | Cần | Bắt được |
|---|---|---|---|
| Unit test Rust của bản vá lõi | `scripts/harness-unit.sh rust`, gate trong `sync-upstream.sh` | build debug (lâu) | logic bên trong lõi |
| **Bộ test này** | `scripts/harness-test.sh`, và tự chạy trong `sync-upstream.sh` sau smoke, trước khi cài | binary, vài phút, không mạng | hành vi nhìn từ ngoài của binary; **không phụ thuộc gate cargo**, nên bản build bằng `SKIP_TESTS=1` vẫn được canh |
| Smoke | `scripts/harness-smoke.sh` | provider thật đang sống | provider thật trả lời qua hcodex |
| Kiểm máy | `scripts/harness-test.sh --live` | `~/.hcodex` | cấu hình trôi: role trỏ model đã bị provider gỡ, key mất, symlink gãy |

Bộ test hỏng thì `sync-upstream.sh` **không cài** bản mới (bỏ qua bằng `SKIP_HARNESS_TESTS=1`).
Kiểm chứng ngược ngày 20/11: chạy trên bản backup trước khi vá 429 thì `RQ-01` và `AG-08` báo
FAIL với đúng câu "running in the Codex CLI … led by OpenAI"; trên bản hiện tại 3 lần chạy liền
đều 109 qua, 0 hỏng, 2 lỗ hổng đã biết, 55 giây (sau khi sửa `AS-33` bên dưới: 112 qua, 1 lỗ
hổng đã biết).

Quy ước khi thêm test:

- Mỗi ca là một hàm `test_<NHÓM><số>_<tên>` có docstring một dòng nói điều nó khẳng định;
  `--list` in ra từ đó, nên danh sách ca luôn khớp với code.
- Sự cố nào đã mất công dò thì thêm một ca ở đây (nếu tái hiện được bằng provider giả lập) hoặc
  vào `harness-smoke.sh` (nếu chỉ provider thật mới lộ).
- Lỗi đã biết nhưng chưa sửa: đánh dấu `@unittest.expectedFailure`, docstring bắt đầu bằng
  `KNOWN GAP`. Nó hiện là `gap`, không chặn cài; khi sửa xong nó hiện `fixed` để nhắc gỡ dấu.
- Không thêm thư viện ngoài, không gọi mạng trong các nhóm offline.

Lần chạy đầu (20/11/2026) bộ test tìm ra:

- **`hc-find-session.sh` thoát mã 1 khi không tìm thấy gì** (grep không khớp dưới `pipefail`).
  Đã sửa.
- **Lỗ hổng `MD-16`**: `supported_reasoning_efforts` / `default_reasoning_effort` trong
  `model_overrides.toml` có tác dụng lên request (`MD-10` qua) nhưng `model/list` của app-server
  vẫn trả thang effort của provider, nên ô chọn model của app hiện cả mức đã bị override bỏ.
  Chưa sửa (cần vá lõi và build lại).
- **`thread/resume` và `thread/fork` không kèm `sandbox` lấy mặc định của config cho thư mục
  đó** (chỉ đọc nếu thư mục chưa là project tin cậy), không lấy sandbox đã ghi trong phiên.
  `hcodex-app` trước đó mở lại phiên Code và đổi provider giữa chừng mà không truyền quyền, nên
  ở thư mục chưa tin cậy phiên Code thành chỉ đọc. **Đã sửa** trong `hcodex-app/src/lib/store.ts`:
  `permissionsFor(kind)` được gửi ở cả `thread/start`, `thread/resume`, `thread/fork`. Canh bằng
  `AS-18`, `AS-33`, `AS-34` (app-server nhận quyền truyền vào) và `SC-08` (app có truyền).
- `thread/resume` trên thread **đang nạp sẵn** trong cùng tiến trình app-server bỏ qua quyền
  truyền vào; chỉ resume sau khi khởi động lại mới áp dụng.
- Provider từ chối kết nối thì hcodex chờ mạng **vô hạn** ("Reconnecting... waiting for
  network"): hành vi mặc định của upstream (`[features] unbounded_connection_retries`, mặc
  định bật), `request_max_retries` / `stream_max_retries` không giới hạn được. Tắt cờ thì lượt
  chạy báo lỗi sau 1 giây (`RT-11`). Với proxy local hay chết, sub-agent sẽ treo theo; cân nhắc
  tắt cờ này trong `config.toml`.
- `hcodex --version` vẫn in `codex-cli 0.0.0` và phần mô tả option trong `--help` còn nhắc
  `~/.codex/config.toml` (chữ của upstream; banner, mô tả gốc và mọi dòng `Usage:` đã đổi tên,
  xem `hcodex_help.rs`); request gửi provider vẫn mang `originator: codex_exec`
  và `user-agent: codex_exec/…`, nên proxy ghi client là "Codex".
- `web_search` (tool kiểu hosted của OpenAI) vẫn được gửi cho provider không phải OpenAI.
  Chưa thấy proxy nào từ chối vì nó, ghi lại để biết khi gặp.

## Xem main và subagent trong pane riêng: `scripts/hc-agents.sh` (29/10/2026)

Vấn đề: muốn thấy agent nào đang chạy gì mà không phải `/subagents` rồi nhảy vào thread,
và lỡ bấm `esc` trong thread con là ngắt nó. Giải pháp: một viewer **chỉ đọc**, chạy ở
terminal/pane khác, tail rollout mà core đã ghi sẵn. **Không đụng core, không hook, không
cần build**; sync đêm không biết nó tồn tại.

```bash
cd ~/github/digital-monorepo && ~/github/codex/scripts/hc-agents.sh   # session mới nhất có cwd bắt đầu bằng $PWD
scripts/hc-agents.sh --latest                                          # session mới nhất bất kỳ
scripts/hc-agents.sh --session <id>                                    # đúng một session
```

Mở nó trong split của iTerm/tmux cạnh hcodex. Hiển thị: `main` (model, lượt, tool, câu lệnh
cuối, đang chờ gì) và cây subagent theo `parent_thread_id`: role, nickname, path, `round N`
(số lần followup), model @ provider, trạng thái ● running / ✓ completed / ✗ error /
interrupted, tool đang chạy, dòng trả lời cuối, thời gian, số tool. Phím: `↑↓` cuộn,
`tab`/`n` chọn, `space` gập/mở, `d` chi tiết, `t` Tasks/DAG, `f` follow, `q` đóng. `q` chỉ
đóng viewer, không ngắt ai.

Cấu tạo (`scripts/hc-agents/`):
- `tail.mjs` (hcodex): quét `~/.hcodex/sessions` 3 ngày gần nhất, chọn thread chính
  (`thread_source != subagent`), gom con theo `parent_thread_id`, tóm tắt mỗi rollout
  (`task_started/task_complete/turn_aborted/error`, `function_call`/`output`, message) và
  lấy brief + số round từ lệnh `spawn_agent`/`followup_task` của thread cha (brief trong
  rollout con là `encrypted_content`, không đọc được). Ghi `~/.hcodex/agents-view/<key>.json`
  mỗi 0,7 s khi có thay đổi.
- `vendor/` = viewer của [omo-herdr-dag](https://github.com/jc01rho/omo-herdr-dag)
  (Apache-2.0, giữ LICENSE + NOTICE), chỉ phần TUI độc lập; phần gắn OmO/Herdr không dùng.
  Node 22 chạy được dù README họ ghi 24.

Giới hạn: chỉ xem, độ trễ ≈ tốc độ core ghi rollout (<1 s); chế độ DAG (`t`) chỉ có khi có
`runs` với cạnh phụ thuộc, `$daily-dev`/`$orch` hiện chưa phát ra, nên mặc định là Tasks.
Một session mở 2 ngày thì "elapsed" của main tính từ lượt hiện tại, của con tính từ lúc spawn.

## Khối sub-agents sống ngay dưới dòng `Working` (01/11/2026)

Không cần gõ gì: khi session chính có agent con đang chạy, dưới dòng `• Working (…)` hiện:

```text
• Working (4m 56s · esc to interrupt)
  sub-agents · ⌥→ open · /subagents details
  ● dev_1      gemini-3.8-flash-high  2m 10s  $ go test ./internal/... -count=1
    Đang thêm case key rỗng vào strict_list.go, chạy lại test
  ● review_1   gpt-6.1-terra          0m 40s  $ git diff HEAD -- account-service/
    Preview cho thấy 3 file reviewable…
  ✓ dev_2      CHANGE REPORT đã gửi
```

Mỗi agent đang chạy: tên (`agent_path` bỏ `/root/`), model, thời gian từ lúc thấy chạy, lệnh
đang chạy (ItemStarted CommandExecution chưa có ItemCompleted), và dòng hoạt động cuối (cùng
bộ tóm tắt `/subagents` của upstream dùng). Agent xong gom thành một dòng `✓`, tối đa 3; không
còn con nào chạy thì khối biến mất. `⌥→`/`⌥←` nhảy vào/ra thread con (phím upstream),
`/subagents` in khối chi tiết + picker.

Cách làm, không đụng core: TUI vốn buffer event của mọi thread con (`app/thread_events.rs`).
`app/agents_live.rs` (hcodex) đọc buffer đó + `agent_navigation` dựng các dòng;
`thread_routing.rs` gọi nó sau mỗi Item/Turn/ThreadClosed của thread con; `chatwidget/
agents_live.rs` chuyển xuống `bottom_pane` (`set_agents_live_block`), `status_indicator_widget`
vẽ sau phần details, cắt theo bề rộng. Thời điểm bắt đầu giữ trong `static` của file hcodex để
không thêm field vào `App` upstream. Khác với `hc-agents.sh` (pane riêng, đọc rollout, thấy cả
lịch sử), khối này chỉ là cái nhìn nhanh trong session.

## `/subagents` có trạng thái, sắp xếp và lọc (05/11/2026)

Picker upstream chỉ có chấm xanh/xám (thread còn mở/đã đóng) và cột uuid. hcodex
(`tui/src/app/session_lifecycle.rs::agent_picker_selection_view_params`, dữ liệu từ
`app/agents_live.rs`) đổi thành:

```
  1. ● Main [default] (current)   working · claude-opus-5.5
  2. ● /root/dev_4                running · gemini-3.8-flash-high · 3m 12s · $ go test ./...
  3. ✓ /root/review_3             done 18m ago · VERDICT PASS …
  4. ✗ /root/review_1             closed
```

- Thứ tự: main, rồi đang chạy, rồi xong/idle, đóng xuống cuối. `⌥→`/`⌥←` vẫn đi theo thứ tự
  spawn như cũ.
- Cột phải: `running` + model + thời gian chạy + lệnh đang chạy (hoặc câu cuối); `done N ago` +
  câu cuối; `idle` khi chưa thấy chạy lần nào trong tiến trình này (vd session vừa resume);
  `closed`.
- Lọc: gõ `running` / `done` / `idle` / `closed`, tên hoặc id ngay trong picker. Tới 26/12/2026 ô
  gõ này chưa bao giờ được bật (`is_searchable` thiếu) dù mục này đã ghi là có; giờ có dòng "Type to
  filter agents…", bảng vẽ lại thì chữ lọc còn nguyên, và các dòng không còn số thứ tự.
- Thời gian chỉ tính từ lúc tiến trình TUI này thấy agent chạy; resume phiên cũ thì agent cũ
  hiện `idle`/`done` không có "N ago".

## Tìm lại session (`/resume` không thấy phiên cũ)

Ba lý do thường gặp và cách xử lý:

1. **`/resume` chỉ liệt kê phiên mở từ đúng thư mục hiện tại.** Phiên mở ở
   `digital-monorepo/esign-service` không hiện khi mày đứng ở root monorepo và ngược
   lại. Trong picker bấm **Ctrl+A** để xem mọi thư mục (có thêm cột CWD), hoặc chạy
   `hcodex resume --all`.
2. **Ô tìm kiếm của picker chỉ khớp tên thread, câu đầu tiên mày gõ và câu cuối** (cùng dấu
   "bị ngắt" / "đang mở" nếu có), không tìm trong nội dung. Mỗi trang 25 phiên, cuộn xuống để tải thêm; Ctrl+E xem trước transcript.
3. Phiên chạy bằng `hcodex exec` bị ẩn; thêm `--include-non-interactive` nếu cần.

Tìm theo **nội dung** (từ khoá bất kỳ trong hội thoại, kể cả câu trả lời của model):

```bash
scripts/hc-find-session.sh "ccq" 30          # từ khoá, số ngày (mặc định 30)
# 2026-10-21T04:26  github/digital-monorepo/esign-service  01a15cb5-...  check cho tao chổ gen hop đồng ccq
hcodex resume 01a15cb5-da89-7b31-823c-98a86cb5726a
```

In ra ngày, thư mục, thread id, câu hỏi đầu tiên, mới nhất trước. Đặt tên thread
(`/rename`-tương đương: `hcodex resume` nhận cả tên) giúp tìm bằng picker về sau.

### `/resume` hiện câu chat cuối, không phải câu đầu (22/12/2026)

Codex gốc hiện trên mỗi dòng của picker tên phiên, không có tên thì câu chat **đầu tiên**. Phiên
dài thì câu đầu không còn nói phiên đang làm gì; sau một lần IDE crash đóng nhiều terminal cùng
lúc, các phiên có giờ cập nhật gần trùng nhau nên cũng không phân biệt được theo thời gian.

| Việc | Ở đâu |
|---|---|
| Mỗi dòng hiện câu **cuối cùng** user gõ, đọc từ đuôi file rollout (256 KB, không thấy thì 2 MB, rồi 8 MB). Bỏ qua message user-role do harness viết (`<environment_context>`, `<turn_aborted>`, `# AGENTS.md`, `[hcodex] …`). Câu cuối ngắn hơn 24 ký tự ("tiếp tục") thì ghép câu trước: `tiếp tục ← <câu trước>`. Cắt ở 240 ký tự | `tui/src/hcodex_resume_last_message.rs` |
| Móc vào picker ở hai chỗ: `load_app_server_page` thay `row.preview`, `Row::matches_query` vẫn tìm theo câu đầu (giữ trong một map theo thread id) | `tui/src/resume_picker.rs`, hai khối có ghi chú `hcodex:` |

Phiên đã đặt tên vẫn hiện tên. Phiên không có file rollout cục bộ, hoặc đuôi 8 MB không có câu user
nào, giữ câu đầu như cũ. Đo trên 25 phiên mới nhất của máy (lớn nhất 42 MB): 87 ms cho cả trang.
Test `hcodex_resume_last_message` (9 test), có trong `scripts/harness-unit-groups.txt`.

### `/resume` đánh dấu phiên bị ngắt và phiên đang mở ở terminal khác (22/12/2026)

IDE crash đóng hết terminal; mở lại `/resume` thì không biết phiên nào lúc đó đang mở. File rollout
không trả lời được: `ShutdownComplete` không được lưu, nên phiên đang chờ ở prompt lúc crash trông
y hệt phiên đóng bình thường (chỉ phiên chết **giữa một lượt** mới lộ ra, 3 trên 109 phiên khi khảo
sát).

Nên mỗi hcodex đang chạy giữ một file `~/.hcodex/open-sessions/<pid>.json` ghi thread id nó đang
hiện, và **giữ khoá** file `<pid>.lock` nằm cạnh nó suốt đời tiến trình.

| Kết thúc kiểu gì | File | Picker hiện |
|---|---|---|
| `/quit`, Ctrl+C thoát bình thường | cả hai bị xoá | không dấu |
| Crash, `kill`, đóng terminal / IDE không thoát hcodex | còn, khoá đã nhả | `[bị ngắt] ` trước dòng |
| Tiến trình còn sống ở terminal khác | còn, khoá đang giữ | `[đang mở] ` trước dòng |

Sống hay chết xét bằng **khoá**, không bằng pid, nên pid bị hệ thống dùng lại sau khi khởi động
lại máy không làm phiên chết trông như đang mở. Resume một phiên bị ngắt thì dấu của nó mất. Dấu
không ai resume tự hết sau 7 ngày. Thoát với lỗi fatal vẫn để lại dấu.

| Việc | Ở đâu |
|---|---|
| Sổ phiên đang mở: ghi, khoá, đọc trạng thái, dọn | `tui/src/hcodex_open_sessions.rs` |
| Ghi khi phiên được gắn làm phiên chính | `tui/src/app/thread_routing.rs`, sau `self.primary_thread_id = Some(thread_id)` |
| Xoá khi thoát không phải fatal | `hcodex_open_sessions::exited`, gọi ở `tui/src/lib.rs`, cuối `run_main` |
| Gắn dấu vào `preview` và tên phiên của từng dòng | `tui/src/resume_picker.rs`, `load_app_server_page` |

Giới hạn: đóng tab terminal bằng nút X mà không `/quit` cũng tính là bị ngắt (hệ điều hành không
phân biệt được với IDE crash). Picker không xếp lại thứ tự; phiên bị ngắt nằm gần đầu vì xếp theo
giờ cập nhật. Chỉ áp dụng cho TUI; `hcodex exec` và app không ghi sổ.

Đã thử bằng tiến trình thật trong pty (home riêng, macOS): đóng pty và `kill -9` để lại file,
`/quit` xoá file, picker hiện `[bị ngắt]` trên các phiên có file không khoá.

**Khoá nằm ở file riêng, không ở chính file ghi (sửa 25/12/2026).** Bản đầu khoá luôn `<pid>.json`.
Trên Unix khoá chỉ là lời khuyên nên chạy được; trên Windows khoá (`LockFileEx`) là **bắt buộc**:
trong lúc một handle giữ khoá độc quyền, không handle nào khác đọc hay ghi được file đó, kể cả
trong cùng tiến trình (lỗi hệ điều hành 33). Hậu quả trên Windows: hcodex không ghi nổi thread id
vào file nó vừa khoá, và tiến trình khác không đọc được file của một phiên đang sống, tức tính
năng này chưa từng chạy ở đó. Lộ ra khi nhóm test TUI lần đầu chạy được trên Windows (7 trong 118
test đỏ, đều lỗi 33).

Giờ `<pid>.json` chỉ được ghi và đọc bình thường, còn khoá đặt lên `<pid>.lock` (file rỗng). File
của bản cũ (khoá ngay trên `.json`, không có `.lock`) vẫn được hiểu: không có `.lock` thì thử khoá
chính `.json` như trước. Dọn: thoát bình thường xoá cả hai; resume một phiên bị ngắt xoá cả hai
file của nó; file chết quá 7 ngày bị xoá kể cả khi không đọc được nội dung.

Test `hcodex_open_sessions` (12 test, 1 chỉ chạy trên Unix), có trong
`scripts/harness-unit-groups.txt`. Nhóm TUI giờ chạy `-p codex-tui --lib`: target test của binary
`codex-tui` làm rustc sập trên Windows (`STATUS_STACK_BUFFER_OVERRUN`), còn các test harness đều
nằm trong lib.

### Skill `$review-code`: chấm một thay đổi theo từng tiêu chí (24/12/2026)

Dựa trên phương pháp của [LLM-as-a-Verifier](https://github.com/llm-as-a-verifier/llm-as-a-verifier)
(MIT): tách tiêu chí hẹp, chấm từng tiêu chí riêng trên thang 1-20, lặp lại nhiều lượt chấm độc
lập, chỉ tin bằng chứng quan sát được (diff, output lệnh đã chạy), không tin lời tác giả.

| Việc | Ở đâu |
|---|---|
| Quy trình: gom bằng chứng, chấm từng tiêu chí k lượt bằng subagent, gộp điểm, báo cáo, best-of-N | `docs/hcodex-skills/review-code/SKILL.md` |
| Bốn tiêu chí mặc định: đúng nguyên nhân, đúng logic, không vỡ hợp đồng cũ, đã kiểm chứng | `criteria/default.md`; mẫu tự viết ở `criteria/TEMPLATE.md` |
| Cộng điểm, khoảng lệch, kết luận, xếp hạng (không để model tự tính) | `scripts/score.py` |

Khác bản gốc: hcodex không đọc được logprob của token điểm, nên thay bằng k lượt chấm độc lập rồi
lấy trung bình và khoảng lệch (thô hơn). Ngưỡng kết luận (dưới 10 là `not ready`, từ 15 là
`ready`, lệch từ 6 điểm là `DISPUTED`) là lựa chọn của skill này, không phải của bản gốc.

```bash
cp -R docs/hcodex-skills/review-code ~/.hcodex/skills/
```

Dùng: `$review-code` (working tree), `$review-code <sha>`, `$review-code main...HEAD k=3`,
`$review-code criteria=docs/review-criteria.md`.

## Sự cố thường gặp

**`401 Unauthorized: invalid or missing API key` từ `http://127.0.0.1:8317/v1/responses`**
(01/12/2026): Fusebox mở cho mọi client khi config của nó không có `api-keys` lẫn
`named-clients`; chỉ cần có một client là mọi request phải kèm key. Chiều 30/11 config có thêm
client `linked` (không rõ cái gì tạo), từ đó key trong `~/.hcodex/provider-credentials/hibox.token`
(tạo 20/10, chưa từng có trong config Fusebox, trước giờ bị bỏ qua) bị từ chối. Sửa: dashboard
Fusebox, Config, Clients, thêm client `hcodex`, chép key nó sinh ra vào `hibox.token`
(`pbpaste | tr -d '[:space:]' > ~/.hcodex/provider-credentials/hibox.token`); không cần restart.
`scripts/harness-smoke.sh` giờ báo riêng ca 401/403 kèm cách sửa, thay cho dòng chung "provider
side, not hcodex"; vẫn là WARN vì đây là cấu hình, không phải lỗi của binary.

**Gemini qua proxy trả 429 "Resource has been exhausted" dù chat thẳng model thì được**
(20/11/2026, Fusebox `127.0.0.1:8317`, `gemini-3.8-flash-high`, provider upstream `antigravity`):
không phải quota và không phải kích thước. Bắt nguyên request của hcodex bằng một server ghi
lại rồi gửi lại vào proxy, cắt dần: bỏ tool vẫn 429, bỏ danh sách skill vẫn 429, chỉ khi đổi
**đoạn mở đầu của prompt hệ thống** thì cùng request 84 KB đó trả 200 (3 lần đổi đều 200, 3 lần
giữ đều 429). Đoạn đó là mở đầu của prompt mặc định `models-manager/prompt.md`: "You are a
coding agent running in the Codex CLI ... led by OpenAI". Backend của Google từ chối request
Gemini mang câu này và trả 429 thay vì lỗi nội dung.

hcodex vốn thay đoạn mở đầu mang danh tính OpenAI bằng câu trung lập
(`normalize_proxy_model_instructions` trong `model-provider/src/local_proxy_models.rs`), nhưng
chỉ nhận ra "You are Codex", "You are GPT", "based on GPT". Prompt mặc định không khớp cả ba
nên lọt. Đã thêm "Codex CLI" và "OpenAI" vào điều kiện, có test
`proxy_models_replace_the_fallback_prompt_opening` dùng đúng prompt mặc định.

Để lần sau không mất nửa ngày, `scripts/harness-smoke.sh` (chạy sau mỗi lần build, trước khi
cài) có thêm hai kiểm tra:

- **Danh tính trong request (không cần mạng)**: dựng một server ghi lại đóng vai provider,
  chạy `hcodex exec` qua nó cho 3 họ model (`gemini-*`, `claude-*`, `gpt-*`), rồi kiểm đoạn mở
  đầu prompt hệ thống không chứa `Codex`, `OpenAI`, `GPT`. Hỏng là FAIL. Bắt được ca upstream đổi
  câu chữ prompt mặc định.
- **Lượt thật theo từng provider/model**: mỗi dòng `provider model` trong
  `~/.hcodex/smoke-turns.txt` (hiện có `hibox gemini-3.8-flash-high`, `hibox claude-haiku-5-5`;
  hoặc `HCODEX_SMOKE_TURNS="hibox:gemini-3.8-flash-high,..."`). Trước tiên **hỏi thẳng provider**
  một request nhỏ: không trả 200 thì WARN và bỏ qua (provider chết hoặc hết quota, không phải lỗi
  harness). Trả 200 mà lượt qua hcodex không ra `pong` trong 90 giây thì FAIL. Lượt qua proxy mặc
  định cũng theo đúng luật này, nên proxy chết không còn chặn việc cài bản mới.

Chạy trên bản **chưa sửa**, smoke mới báo đúng cả hai: 3 dòng "system prompt … opens with an
OpenAI identity" và "hibox/gemini-3.8-flash-high answers directly, but the turn through hcodex
did not answer".

Lỗi này trông giống rate limit thật vì hcodex retry 429 rồi treo vài phút ("Reconnecting…
n/5"), và mỗi lần 429 làm Fusebox khoá tài khoản khoảng 10 giây ("all accounts for … are rate
limited"), nên gọi thẳng ngay sau đó cũng 429. Cách kiểm nhanh khi gặp lại: xem
`~/Library/Logs/fusebox.log`, nếu `client_app="Codex"` toàn 429 còn client khác 200 trong cùng
phút thì là do nội dung request, không phải quota.

**MCP Jira không có tool / agent tự `curl` Atlassian bằng token trong config** (phát hiện
16/10/2026): config cũ khai `npx -y @sooperset/mcp-atlassian`, package này **không tồn tại
trên npm** (404) nên server MCP chưa từng chạy, mỗi lần mở hcodex mất vài giây chờ npx
thất bại, model không thấy tool `jira` rồi đọc token trong `config.toml` để `curl` thẳng
REST API (token lọt vào rollout `~/.hcodex/sessions/*.jsonl`; trong sandbox mặc định
không có mạng nên "không kết nối được"). Đã đổi sang bản thật (Python):

```toml
[mcp_servers.jira]
command = "/Users/you/.local/bin/uvx"
args = ["mcp-atlassian", "--env-file", "/Users/you/.hcodex/jira.env"]   # JIRA_URL, JIRA_USERNAME, JIRA_API_TOKEN
startup_timeout_sec = 60
```

`~/.hcodex/jira.env` quyền 0600, token không còn trong `config.toml`. Nên đổi token Jira
sau khi sửa vì token cũ đã nằm trong rollout.

**`Error: this CLI has no complete local package; install a packaged Codex CLI…`**
khi mở `hcodex` (từ sync 13/10/2026): upstream mặc định chạy TUI qua một
app-server daemon nền và tự cài "package" của CLI; bản build từ source không có
package đó. Từ 26/12/2026 hcodex để `daemon_auto_start` **tắt mặc định** (`features/src/lib.rs`), nên
máy mới cài mở được ngay; trước đó chỉ máy nào có hai dòng này trong `~/.hcodex/config.toml` mới mở được:

```toml
[features]
daemon_auto_start = false      # chạy app-server nhúng, tương đương --no-daemon
```

Hệ quả: `hcodex agents` (command center dùng chung daemon) không dùng được, và
`hcodex remote-control` không có đối số chạy ở foreground;
`/agents` và `/subagents` trong TUI vẫn chạy bình thường.


- `Model provider ... not found` / lỗi kết nối → proxy chưa chạy ở `:8181`,
  hoặc set `HCODEX_PROXY_URL` đúng.
- `Code Mode is unavailable ... codex-code-mode-host: host executable was not found`
  → chưa symlink `codex-code-mode-host` cạnh `hcodex` (xem Build & cài).
- `Selected model is at capacity. Please try a different model.` → proxy/gateway
  báo `server_is_overloaded` giữa stream. hcodex tự retry với status
  "Model at capacity, retrying... n/m" (chờ 2s, 4s, 8s, 16s, 30s…); chỉ khi hết
  lượt mới báo lỗi. Mặc định 5 lượt (~60s); proxy hay nghẽn lâu thì tăng trong
  `config.toml`:
  ```toml
  [model_providers.cliproxy]
  stream_max_retries = 10        # ~3.5 phút chờ tổng cộng
  ```
  (Provider `openai` giữ hành vi upstream: không retry, để mày đổi model.)
- `exceeded retry limit, last status: 429 Too Many Requests` ngay sau 1 request →
  provider trả 429 (rate limit). codex gốc không retry 429 (với OpenAI 429 = hết
  quota). hcodex: provider **không phải OpenAI** được retry ở lớp HTTP, tôn trọng
  `Retry-After` (tối đa 60s; `0`, `1` hay một giờ đã qua thì coi như không có), không có thì chờ
  2s/4s/8s/16s/30s; số lượt =
  `request_max_retries` (mặc định 4). Tăng nếu proxy hay giới hạn:
  ```toml
  [model_providers.cliproxy]
  request_max_retries = 8
  ```
- Proxy trả `usage_limit_reached` để probe quota hoặc `rate_limit_exceeded` trong
  SSE → hcodex không ghi nó thành quota OpenAI. `rate_limit_exceeded` trong stream: retry lại
  toàn request theo `stream_max_retries` (chờ 2s→30s), hiện status `Provider rate limit,
  retrying...`. `usage_limit_reached` đến bằng HTTP 429: chỉ retry ở lớp HTTP theo
  `request_max_retries`, hết lượt là báo lỗi.
- Sub-agent "đứng" hàng giờ, block sub-agents vẫn hiện lệnh cuối, main cứ
  `Waiting for agents` (gặp 03/11/2026 với `reviewer` trên cliproxy): proxy trả 503
  kèm `Retry-After: 12353` (3h26m) và core **ngủ đúng chừng đó** trước khi thử lại,
  không báo lỗi vì vẫn là "retry 1/5". Nhận dạng: rollout của con không có dòng mới
  sau một `function_call_output`, và `logs_2.sqlite` có `Request completed ... status=503`
  với `retry-after` lớn ngay trước đó. Từ bản sửa 03/11/2026
  (`core/src/responses_retry.rs::cap_provider_retry_after`), provider **không phải
  OpenAI** chỉ được chờ tối đa **60s** mỗi lượt dù header đòi bao nhiêu (log WARN
  `provider Retry-After exceeds the hcodex ceiling`); hết `stream_max_retries` (5 lượt,
  ~5 phút) thì turn con fail và `wait_agent` của main nhận lỗi để đổi provider. Chữa
  tại chỗ khi gặp: sửa `model_provider` của role sang provider khác (role file được
  đọc lại ở mỗi lần spawn, không cần restart), `esc` cắt lượt wait của main rồi bảo
  nó `close_agent` con treo và spawn lại.
- `/model` hiện danh sách cũ → danh sách được cache 5 phút ở
  `~/.hcodex/models_cache-<provider-hash>.json` (OpenAI chính chủ vẫn dùng
  `models_cache.json`). Mỗi provider như `cliproxy`, `kr` có cache riêng; xoá
  file hash tương ứng hoặc toàn bộ `models_cache-*.json` để buộc tải lại.
- `hook: SessionStart Failed` / `UserPromptSubmit Failed` trong `hcodex exec`, câu trả lời
  không còn `<openviking-context>` → plugin cache vừa re-sync, fingerprint thư mục plugin
  đổi nên hook bị từ chối ("plugin contents changed; hook approval required"). Chạy
  `scripts/hc-approve-hooks.sh ~/github/<repo>` (hoặc `/hooks` trong TUI), rồi mở
  session mới. Không liên quan tới OpenViking server hay API key (26/10/2026 từng nhầm).
  Gốc rễ (xác minh 26/10/2026): upstream OpenViking sửa `examples/codex-memory-plugin`
  liên tục (5 commit trong 22–26/10, hai lần riêng ngày 26/10) nhưng **không đổi version
  0.11.15**; marketplace `docs.openviking.ai/dl/plugins/memory-plugins.git` là repo sinh
  tự động (1 commit, ngày 2000-01-01) nên revision đổi theo; còn hcodex/app-server mỗi
  lần khởi động chạy thread `plugins-marketplace-auto-upgrade` re-clone marketplace và
  cài đè cache (`~/.hcodex/plugins/cache/openviking/openviking-memory/0.11.15`). Hệ quả:
  mỗi commit upstream ⇒ lần mở hcodex kế tiếp hook chết im cho tới khi approve lại.
  Chữa tận gốc: `[features] plugin_marketplace_auto_upgrade = false` + cập nhật thủ công
  bằng `scripts/hc-update-plugins.sh` (mục "Đóng băng plugin cache").
- `/model` sau khi đổi provider giữa hội thoại hiện danh sách của provider cũ gắn tên provider
  mới (ví dụ `local-proxy via cliproxy (antigravity)`), provider cũ biến mất khỏi danh sách,
  provider vừa chọn hiện hai lần (28/10/2026): catalog model được nạp một lần lúc khởi động cho
  provider ban đầu (`App.model_catalog`) và mọi widget sau fork dùng lại. Fix: sau khi fork
  thành công, `switch_provider_in_place` tải `{base_url}/models` của provider mới và thay catalog
  (`refresh_model_catalog_for_provider`, `ChatWidget::set_model_catalog`); tải lỗi thì giữ
  catalog cũ và báo "Could not load the model list of `<id>`". Log kiểm chứng trong
  `~/.hcodex/logs_2.sqlite`: `hcodex: model catalog reloaded for provider switch`.
- "This chat uses X, but Codex now uses Y, so this chat is read-only" (upstream `55c099a142`,
  từ sync 31/10/2026). Upstream so provider của thread với provider trong config trên đĩa
  (profile `-p`), lệch là khoá nhập liệu. Nó bắn cả khi `/model` đổi provider **trong phiên**:
  fork sang hibox thành công rồi bị khoá ngay vì profile vẫn là kr (gặp 04/11/2026). Từ
  04/11/2026 hcodex có flag `[features] thread_keeps_provider = true` (đã bật trong
  `config.toml`, mặc định tắt để giữ test upstream): thread chạy tiếp trên provider đã ghi
  miễn provider đó có trong `[model_providers]`; áp dụng cho cả nhập liệu
  (`check_thread_model_provider_for_input`) lẫn resume (`load_for_resume`,
  `app-server/src/config_manager.rs`). Provider lạ vẫn bị khoá như upstream. Khi chưa có
  bản build này: resume bằng đúng profile của thread (status line có `provider: <id>`),
  hoặc `c` chat mới có câu dẫn, `n` chat mới, `esc` chọn chat khác.
  Test: `cargo test -p codex-app-server --lib -- thread_keeps_provider input_provider_check`
  (2 test `catalog_reload_*` cùng crate fail sẵn vì hcodex mặc định `local-proxy`, upstream mong
  `openai`; gate sync không chạy nhóm này).
  **Từ sync 19/11/2026 không cần flag nữa**: upstream `e115d5f90d` ("Keep threads on their saved
  model provider when defaults change") bỏ hẳn bước so provider khi nhập liệu
  (`check_thread_model_provider` giờ chỉ xét managed requirements) và khi resume thì ép thread về
  provider đã lưu. Bản vá hcodex trong `config_manager.rs` đã gỡ; `thread_keeps_provider` thành cờ
  rỗng (để nguyên trong `config.toml` cũng được). Test canh hành vi:
  `cargo test -p codex-app-server --lib -- thread_on_other_configured_provider_stays_writable`.
- Đổi provider trong một session **chưa có lượt nào** báo `thread/fork failed: no rollout found`:
  upstream ghi rollout lười, chưa có file để fork. Bản cũ: gửi một câu trước rồi đổi, hoặc mở
  `hcodex -p <profile>` thẳng. Từ 03/11/2026 (`tui/src/app/provider_setup.rs`): gặp lỗi này
  hcodex tự mở thread mới trên provider vừa chọn (không có gì để mang theo) và báo
  "Now using `<model>` via `<provider>` (new chat …)".
- `zsh: command not found: hcodex` dù `~/.cargo/bin/hcodex` vẫn có (31/10/2026): symlink trỏ vào
  `codex-rs/target/release/hcodex` mà thư mục `target` đã bị xoá. Từ 01/11/2026 script cài
  **copy** binary vào `~/.hcodex/bin/` và symlink `~/.cargo/bin/hcodex` vào đó, nên xoá cả
  `target` cũng không sao. Nếu vẫn gặp: `scripts/sync-upstream.sh --rollback` (lấy từ
  `~/.hcodex/backup`).
- **Dọn ổ cứng**: được xoá `codex-rs/target/debug` (test gate, ~20 GB, script giờ tự xoá sau mỗi
  lần cài; `KEEP_DEBUG=1` để giữ khi đang chạy test nhiều trong ngày), toolchain rustup cũ
  (`rustup toolchain uninstall <ver>`, giữ bản `rust-toolchain.toml` đang pin), `~/.hcodex/.tmp/git-*`.
  **Giữ**: `~/.hcodex/bin` (binary đang chạy), `~/.hcodex/backup`, `~/.hcodex/sessions`
  (`/resume`), `~/.cargo/registry` + `~/.cargo/git` (dependency, xoá là tải lại),
  `~/.cargo/.rusty_v8` (V8 prebuilt), `target/release/deps` (giữ thì rebuild 40 phút thay vì 2 giờ).
- Bấm "Trust and continue" báo `config/batchWrite failed … Invalid configuration: invalid
  transport in mcp_servers.jira` (03/11/2026): file profile (`kr.config.toml`) có bảng lẻ
  `[mcp_servers.jira.tools.*]` trong khi `command` của jira ở `config.toml`; TUI ghi trust vào
  file profile rồi validate riêng file đó nên jira "không command, không url". Quy tắc: mọi
  bảng `[mcp_servers.<x>…]` để chung một file với khối `[mcp_servers.<x>]` có `command`/`url`
  (đã chuyển vào `config.toml`).
- `hcodex exec` treo → stdin không phải TTY, thêm `</dev/null`.
- Lỗi 401 tới `chatgpt.com/backend-api/plugins/featured` → do không login
  ChatGPT, vô hại.
- Không thấy lệnh trong tab terminal cũ → `hash -r` hoặc mở tab mới.

## Liên quan

- App desktop giờ nằm ngay trong repo này ở `hcodex-app/` (xem mục "App desktop: `hcodex-app/`").
  Repo cũ `~/github/codex-ide` còn nguyên trên máy Mac nhưng không dùng nữa.
