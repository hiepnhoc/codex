# hcodex cho người mới: cài, dùng, sửa, test

Tài liệu ngắn để một developer mới tải hcodex về là dùng được, và sửa được harness mà không
làm hỏng nó. Lịch sử và lý do của từng bản vá nằm ở [HCODEX.md](HCODEX.md); file này chỉ nói
việc phải làm.

hcodex là một fork cá nhân của `openai/codex`: lõi vẫn theo upstream, phần của mình là
**harness**, tức lớp làm cho mọi model (kể cả model rẻ qua proxy) dùng được công cụ của codex.
Branch làm việc là `my-harness`; `main` chỉ là bản sao upstream, không commit vào.

## 1. Cài và chạy (không cần build)

```bash
# macOS (Apple Silicon)
curl -fsSL https://github.com/hiepnhoc/codex/releases/latest/download/install.sh | sh
```

```powershell
# Windows (PowerShell thường, không cần Admin)
irm https://github.com/hiepnhoc/codex/releases/latest/download/install.ps1 | iex
```

Binary nằm ở `~/.hcodex/bin`. Trên Windows cài thêm **Git for Windows** (script và hook của
harness là bash). Biến môi trường của installer: `HCODEX_RELEASE` (bản cụ thể),
`HCODEX_INSTALL_DIR`, `HCODEX_BACKUP_DIR`, `HCODEX_NO_BACKUP=1` (ổ gần đầy),
`HCODEX_NO_PATH_UPDATE=1`, `HCODEX_BASE_URL` (tải từ nơi khác, dùng cho test),
`HCODEX_DRY_RUN=1` (chỉ in URL).

Lần chạy đầu, hcodex cần một provider nói Responses API kiểu OpenAI:

```bash
hcodex                    # TUI; gõ /provider để thêm provider: id, base URL, key, chọn model
hcodex -p <id>            # mở bằng provider đã thêm
hcodex exec "giải thích repo này" </dev/null     # chạy một lượt, không giao diện
```

Không có config thì hcodex gọi provider dựng sẵn `local-proxy` ở `http://127.0.0.1:8181/v1`
(đổi bằng `HCODEX_PROXY_URL`, key qua `HCODEX_PROXY_API_KEY`). Cấu hình ở
`~/.hcodex/config.toml`, key của từng provider ở `~/.hcodex/provider-credentials/<id>.token`.
**Không bao giờ commit hai thứ đó**: repo này public.

## 2. App desktop

```bash
cd hcodex-app && pnpm install
pnpm tauri dev            # chạy app; pnpm tauri build để đóng gói
```

App là vỏ Tauri + React gọi `hcodex app-server` qua JSON-RPC; nó không link mã Rust của lõi.
Kiểu TypeScript của giao thức (`src/protocol/`) được sinh từ binary hcodex đang cài, không
commit. Trên Windows cần VS Build Tools (C++) và Rust stable MSVC.

## 3. Code nằm ở đâu

| Phần | Thư mục | Ghi chú |
|---|---|---|
| Lõi + bản vá harness | `codex-rs/` | Mọi chỗ sửa so với upstream có comment chứa `hcodex` |
| App desktop | `hcodex-app/` | `src/lib/*.ts` là logic thuần, `src/components` là giao diện |
| Test từ bên ngoài binary | `scripts/harness-tests/` | Provider giả, không cần mạng |
| Đo theo model | `scripts/harness-bench/` | Chỉ đo, không đổi harness |
| Installer | `scripts/install/` | Bản trong release là hai file này |
| Phát hành, CI | `.github/workflows/hcodex-*.yml` | |

Tìm mọi bản vá harness trong lõi:

```bash
grep -rIn -i hcodex --include=*.rs codex-rs | grep -v target
```

## 4. Test: ba lớp, một lệnh

```bash
scripts/harness-unit.sh            # mọi unit test: py, app, rust
scripts/harness-unit.sh py app     # vài chục giây, không build gì
scripts/harness-unit.sh rust       # vài phút tới vài chục phút (lần đầu biên dịch)
scripts/harness-unit.sh desktop    # phần Rust của app desktop (biên dịch Tauri; không nằm trong lượt mặc định)
scripts/harness-test.sh [binary]   # bộ test từ bên ngoài, trên binary thật
```

| Lớp | Test cái gì | Ở đâu | Khi nào chạy |
|---|---|---|---|
| `py` | Chấm điểm của bench, thư viện test, installer với một release giả trên 127.0.0.1, script nằm trong skill, script sync trong repo git tạm | `scripts/harness-tests/test_*_unit.py` (mã BN, HL, IN, SS, SY) | Sửa `scripts/` |
| `app` | Thư viện của app (hàm thuần, client JSON-RPC, hai transport, store nhận notification) trong node; từng component render trong jsdom: trạng thái hiển thị, thao tác của người dùng và request nó gây ra; rồi type-check | `hcodex-app/tests/*.test.ts` (thư viện), `<Component>.ui.test.tsx` (component), `tests/dom.ts` (vitest + Testing Library) | Sửa `hcodex-app/` |
| `desktop` | Phần Rust của app: chọn binary và home, chuyển output của app-server thành event, ghi request | `hcodex-app/src-tauri/src/tests.rs` | Sửa `hcodex-app/src-tauri/` |
| `rust` | Từng bản vá harness trong lõi và TUI | cạnh file được vá, tên `*hcodex*tests*.rs`; nhóm ở `scripts/harness-unit-groups.txt` | Sửa `codex-rs/` |
| suite | Hành vi của **binary**: request gửi provider, retry, catalog, sub-agent, hợp đồng app-server | `scripts/harness-tests/test_*.py` (mã ID, RQ, TN, RT, MD, PV, AG, AS, MM, SK, PL, SC) | Sau khi build |

Unit test trả lời "hàm này đúng chưa" trong vài giây; suite trả lời "binary sắp phát hành có
làm đúng với provider không". Cả hai chạy trên CI mỗi lần push `my-harness`
(`hcodex-harness-ci.yml`), và suite chạy lại trên đúng hai binary Mac + Windows trước khi một
release được đăng.

Trên Windows, đặt chỗ ghi tạm ra ổ rộng trước khi chạy:

```bash
export TMP=F:/hcodex-tmp TEMP=F:/hcodex-tmp HCODEX_TEST_ROOT=F:/hcodex-tests
```

(`HCODEX_TEST_ROOT` không được chứa `tmp`/`temp` trong đường dẫn: hcodex coi home như vậy là
thư mục tạm và in cảnh báo làm hỏng vài test.)

## 5. Thêm hoặc sửa một bản vá harness

1. **Đo trước.** Chạy `scripts/harness-bench/run.py` với model liên quan để có số "trước".
   Một bản vá không có số trước/sau thì không biết nó giúp hay hại.
2. **Sửa ít dòng nhất trong file của upstream**, phần còn lại để ở file riêng (ví dụ
   `apply_patch_compat.rs`, `hcodex_meter.rs`). Mỗi chỗ sửa có comment `hcodex:` nói *vì sao*
   và thấy ở model nào, ngày nào.
3. **Viết unit test cạnh nó**, trong file tên `*_hcodex_tests.rs` hoặc module `hcodex_tests`
   (CI tự nhặt theo tên đó). Hàm cần test mà dính `Session` thì tách phần tính toán ra hàm
   thuần rồi test hàm đó.
4. **Thêm một test vào suite** nếu hành vi nhìn thấy được từ bên ngoài (request, tool output,
   số lượt gọi provider). Mã test tiếp theo trong khu vực đó, docstring một dòng nói bất biến.
5. **Model có thể tắt được thì thêm cờ** trong `codex-rs/features/src/lib.rs` và ghi mặc định
   vào `features/src/hcodex_tests.rs`.
6. Chạy `scripts/harness-unit.sh`, build, chạy `scripts/harness-test.sh <binary>`, đo lại.
7. Ghi vào HCODEX.md: thấy gì, sửa ở đâu, số trước/sau.

Ba bẫy đã từng dính:

- **Xuống dòng CRLF.** File nhúng vào binary bằng `include_str!` (prompt, template, grammar)
  phải là LF. `.gitattributes` ép `eol=lf`; nếu checkout cũ còn CRLF thì chạy
  `git rm --cached -r -q . && git reset --hard -q` trên cây sạch (đã commit hết). Bản Windows 0.1.5/0.1.6 gửi system prompt 130 ký
  tự vì lỗi này (test RQ23 và unit test của `local_proxy_models.rs` giờ chặn nó).
- **Test bị skip trên một hệ điều hành** thì lỗi chỉ lộ trên hệ kia. Trước khi `skipIf`, tìm
  cách chạy được ở cả hai (RQ10 từng skip trên Windows và che một lỗi thật).
- **Đường dẫn Windows trong TOML/regex/URL**: `\` phải đổi thành `/` hoặc escape.

## 6. Phát hành

```bash
gh workflow run hcodex-release.yml --ref my-harness -f version=0.1.7
```

Workflow build Mac + Windows, chạy suite trên cả hai binary, rồi mới đăng release. Mất 2 đến
3 giờ trên runner miễn phí. CI phải xanh trên commit đó trước khi phát hành.

## 7. Đồng bộ với upstream

`scripts/sync-upstream.sh` (trên Mac): rebase `my-harness` lên `openai/codex`, chạy đúng các
nhóm unit test ở `scripts/harness-unit-groups.txt`, build, smoke test, chạy suite, rồi mới
cài binary mới. Hỏng ở bước nào thì binary cũ vẫn nằm nguyên.
