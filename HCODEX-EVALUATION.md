# Đánh giá hcodex: harness và độ bền so với Codex, Claude Code

**Ngày đánh giá:** 31/12/2026

**Phiên bản hcodex được xem xét:** commit `a4ed113001`, nhánh `my-harness`

**Tính chất:** đánh giá kỹ thuật có giới hạn, không phải chứng nhận bảo mật hay kiểm toán toàn diện.

## 1. Kết luận điều hành

**hcodex là một fork và harness được đầu tư nghiêm túc trên nền OpenAI Codex.** Giá trị riêng rõ nhất là lớp tương thích cho các model và provider khác nhau: chuyển đổi định dạng tool, khắc phục một số lỗi tool-call và patch, retry, nudge, kiểm tra dự án và cấu hình sub-agent theo provider.

Những cải tiến này có code và test cụ thể, không chỉ là thay đổi thương hiệu. Tuy nhiên, phần lớn nền tảng agent — bao gồm vòng lặp, tool runtime, sandbox và session — được thừa hưởng từ Codex. Không nên tính toàn bộ nền tảng đó là phát triển mới của hcodex.

**Chưa có đủ bằng chứng để kết luận hcodex an toàn hay đáng tin hơn Codex hoặc Claude Code nói chung.** Benchmark hiện tại còn nhỏ và không đồng nhất; đồng thời audit tìm thấy các rủi ro đáng ưu tiên ở context limit và verify gate.

Khuyến nghị tổng quát: hcodex đáng dùng và tiếp tục phát triển cho môi trường đa provider, đặc biệt khi cần model không hoàn toàn tương thích. Trước khi xem nó là một harness được harden cho các tác vụ nhạy cảm, cần xử lý các phát hiện trong báo cáo và chạy benchmark có kiểm soát.

## 2. Phạm vi và thuật ngữ

- **Harness** là lớp điều phối xung quanh model: cung cấp công cụ, điều khiển thực thi, xử lý kết quả, context, retry, quyền và kiểm chứng.
- **Hardness / hardening** ở đây chỉ độ vững của hệ thống trước lỗi và tình huống không thuận lợi: model gọi tool sai hoặc không gọi, provider lỗi, session dài, tiến trình treo, kiểm tra thất bại và ranh giới quyền.
- Báo cáo này đánh giá **một snapshot source cụ thể**, không khẳng định trạng thái hiện tại của mọi bản build hay cấu hình người dùng.
- Working tree có các thay đổi source ngoài phạm vi báo cáo. Báo cáo là kết quả lịch sử cho commit nêu trên, **không đánh giá lại các thay đổi chưa commit đó**.
- Phần Codex dựa trên source local được đối chiếu. Phần Claude Code dựa trên tài liệu chính thức được nhóm nghiên cứu tham khảo; không phải audit source nội bộ Claude Code.

### Lưu ý về baseline

Ref `upstream/main` có sẵn tại máy ở commit `4c7187ed9a` ngày 14/12/2026, cũ hơn một phần lịch sử đã có trong nhánh hcodex. HEAD hcodex cũng chứa commit upstream `11be221f5a` ngày 23/12/2026. Vì vậy, diff với ref `upstream/main` local không thể được xem trực tiếp là toàn bộ phần do hcodex tự phát triển. Báo cáo không khẳng định ref đó là bản upstream mới nhất.

## 3. Bảng so sánh

| Tiêu chí | hcodex | Codex gốc, theo snapshot đã xem | Claude Code, theo tài liệu chính thức được tham khảo |
|---|---|---|---|
| Nền tảng | Fork Codex; thêm compatibility và cơ chế phục hồi | Agent loop, tool runtime và session nền tảng | Agent loop và tool do Claude Code quản lý; implementation nội bộ không được audit |
| Provider và model | Tập trung vào provider Responses-compatible, gồm các model/gateway có hành vi khác nhau; có provider theo role | Có provider abstraction, không chỉ OpenAI; có các backend như Ollama và LM Studio | Cấu hình thiên về Claude và các route hỗ trợ; không có cơ sở khẳng định parity với mọi model tùy ý |
| Tool compatibility | Flatten namespace và reverse routing; xử lý một số output/tool-call không chuẩn | Kiến trúc registry/router/runtime đã có sẵn | Có bộ công cụ và MCP theo tài liệu; chưa so sánh nội bộ ở mức source |
| Retry và nudge | Thêm retry cho provider ngoài OpenAI và nudge có giới hạn | Có stream retry, backoff và fallback trong snapshot được đọc | Tài liệu mô tả retry với lỗi tạm thời, stream và trường hợp thiếu tool-call |
| Sandbox và quyền | Thừa hưởng nền Codex; verify gate riêng chạy ngoài sandbox | Có sandbox theo hệ điều hành và approval flow | Có permission và Bash sandbox; tài liệu nêu rõ giới hạn của sandbox |
| Verification | Project check tích hợp, có thể đưa lỗi về model; optional và fail-open khi hết lượt/timeout | Có hooks làm điểm mở rộng; không có verify gate riêng của hcodex trong snapshot so sánh | Có hooks, trong đó Stop có thể chặn completion khi được cấu hình |
| Context và resume | Thừa hưởng compaction/persistence; có thêm context cho nudge; cần chú ý context limit mặc định | Có compaction, memory pipeline và rollout | Tài liệu mô tả compaction, memory, resume, fork và checkpoint, với giới hạn khôi phục |
| Mức độ kiểm chứng | Source và test có thể kiểm tra; có benchmark riêng nhưng còn hạn chế | Source mở, có thể kiểm tra | Đánh giá này dựa vào tài liệu và quan sát bên ngoài, không kiểm tra source nội bộ |

Không có ô nào trong bảng này là bằng chứng một sản phẩm thắng toàn diện: cấu hình, model, phiên bản, hệ điều hành và bài kiểm thử đều ảnh hưởng kết quả.

## 4. hcodex thêm gì so với nền Codex?

### 4.1. Tương thích tool và provider

`codex-rs/core/src/tools/flat_namespaces.rs:104` chuyển namespace tools thành function tools cho các provider không hỗ trợ cấu trúc gốc. `codex-rs/core/src/tools/router.rs:180` giữ khả năng định tuyến ngược. Đây là thay đổi có ý nghĩa thực tế khi dùng gateway hoặc model có hợp đồng tool khác nhau.

`codex-rs/codex-client/src/retry/hcodex_rate_limit.rs:19` bổ sung cách xử lý rate limit cho provider bên thứ ba, gồm nhịp chờ và giới hạn giá trị `Retry-After`. Các test integration liên quan đã được audit viên xem xét, nhưng không được chạy lại trong lúc xuất báo cáo này.

### 4.2. Patch và phục hồi khi model ngừng sớm

Các test patch được xem xét bao gồm trường hợp thay đổi có thể khớp hai vị trí: hệ thống không tự đoán khi mơ hồ. Test cũng bao phủ một số trường hợp ranh giới hunk và giữ line ending. Đây là hướng an toàn hơn fuzzy matching vô điều kiện, nhưng không chứng minh mọi patch sai đều được xử lý đúng.

`codex-rs/core/src/session/hcodex_nudge_budget.rs:19` giới hạn nudge ở năm lần liên tiếp và 30 lần trong một turn. Giới hạn này giảm một dạng vòng lặp tốn tài nguyên; bản thân nudge vẫn là heuristic và không đảm bảo task đúng hay hoàn thành.

### 4.3. Sub-agent, verification và quy trình

`codex-rs/core/src/agent/role.rs:197` hỗ trợ cấu hình provider theo role khi tính năng tương ứng được bật. Verify gate bổ sung khả năng chạy project check sau thay đổi và đưa lỗi trở lại cho model. Repo cũng có test harness, benchmark và các workflow CI/release riêng cho fork.

Đây là các lớp bổ sung hữu ích. Đổi lại, nhiều provider, proxy và heuristic hơn đồng nghĩa có thêm tích hợp phải kiểm thử, thêm nguồn lỗi và chi phí duy trì fork khi upstream thay đổi.

### 4.4. Phần chủ yếu thừa hưởng

Agent loop, tool runtime, cơ chế session, sandbox và unified exec là nền Codex. Audit so với commit `11be221f5a` không thấy thay đổi trong các cây `codex-rs/exec-server`, `codex-rs/sandboxing` và `codex-rs/core/src/unified_exec`. Vì vậy, sức mạnh của các phần này không nên được mô tả như kiến trúc mới do hcodex tự xây.

## 5. Phát hiện về hardness

### P1 — Context limit chưa biết được giả định là một triệu token

**Bằng chứng source:** `codex-rs/model-provider/src/local_proxy_models.rs:39` và `codex-rs/model-provider/src/local_proxy_models.rs:410` đặt giả định cho model thiếu metadata context. Ngưỡng compaction sử dụng thông tin model tại `codex-rs/protocol/src/openai_models.rs:627`.

**Rủi ro suy luận:** nếu cửa sổ thực tế của model nhỏ hơn nhiều, hệ thống có thể compact quá muộn và gặp lỗi context trong session dài. Audit xác định giả định trong code, nhưng không tái hiện sự cố với provider cụ thể.

**Đề xuất:** dùng giới hạn bảo thủ hoặc trạng thái unknown/override rõ ràng; bổ sung regression test cho `/models` không có metadata và kiểm thử session gần giới hạn thực.

### P1 — Verify gate thu toàn bộ output trước khi cắt ngắn

**Bằng chứng source:** `codex-rs/core/src/session/hcodex_verify_gate.rs:339` dùng `wait_with_output()` để thu stdout/stderr đầy đủ; phần hiển thị mới được giới hạn sau đó.

**Rủi ro suy luận:** một check in output liên tục có thể gây áp lực bộ nhớ hoặc OOM trước khi timeout kết thúc. Audit chưa chứng minh OOM bằng runtime stress test.

**Đề xuất:** drain output liên tục vào bounded buffer hoặc spool có giới hạn, đồng thời giữ timeout và cleanup; thêm test với tiến trình sinh output lớn.

### P1 — Verify gate chạy ngoài sandbox và approval flow của agent

**Bằng chứng source:** `codex-rs/core/src/session/hcodex_verify_gate.rs:13` mô tả ranh giới này; phần chạy command ở `codex-rs/core/src/session/hcodex_verify_gate.rs:310`.

**Ý nghĩa:** command được cấu hình có thể chạy script hoặc nội dung dự án mà agent vừa sửa. Tin chuỗi command không đồng nghĩa tin toàn bộ nội dung mà command thực thi. Đây là một trust grant có chủ đích, **không phải bằng chứng đã tái hiện sandbox escape**.

**Đề xuất:** cân nhắc chạy check qua sandbox/approval hiện có hoặc cung cấp một cơ chế cấp quyền riêng, tường minh và giới hạn. Với repo nhạy cảm, dùng môi trường cô lập phù hợp và hiểu rõ quyền của test runner.

### P2 — Verify gate không phải fail-closed

**Bằng chứng source:** `codex-rs/core/src/session/hcodex_verify_gate.rs:128` và `codex-rs/core/src/session/turn.rs:931` cho thấy sau khi hết số vòng sửa, timeout hoặc không khởi động được, gate có thể cảnh báo rồi cho turn kết thúc. Gate cũng là tùy chọn.

**Ý nghĩa:** không thể diễn giải nó là bảo đảm “mọi thay đổi đã vượt qua kiểm tra trước completion”. Hành vi này có thể phù hợp với thiết kế advisory, nhưng cần được gọi tên chính xác.

**Đề xuất:** tài liệu hóa rõ semantics; nếu cần quality gate bắt buộc, thêm strict mode với kết quả thất bại có thể đọc bằng máy và kiểm thử các nhánh failure/timeout.

### P2 — Change detector dựa trên metadata, không phải nội dung

**Bằng chứng source:** `codex-rs/core/src/session/hcodex_verify_gate.rs:429` so sánh metadata như kích thước và modification time. Test được xem tại `codex-rs/core/src/session/hcodex_verify_gate_tests.rs:187` chưa chứng minh trường hợp nội dung đổi nhưng size và mtime giữ nguyên.

**Rủi ro suy luận:** có thể bỏ sót một thay đổi như vậy và không kích hoạt verify. Đây là trường hợp biên được suy ra từ phương pháp so sánh, chưa phải sự cố production đã được tái hiện.

**Đề xuất:** dùng content hash hoặc cơ chế phát hiện thay đổi có contract phù hợp; bổ sung regression test cho cùng size và mtime.

## 6. So sánh thực tế với Claude Code

Claude Code không nên bị mô tả là thiếu retry: tài liệu được tham khảo mô tả xử lý lỗi tạm thời, watchdog cho stream và retry trong một số trường hợp thiếu tool-call. Sự khác biệt với hcodex nằm ở implementation, mức giới hạn và khả năng tùy biến; không có benchmark đủ mạnh trong audit này để xếp hạng tổng quát.

Claude Code có các lifecycle hooks, bao gồm Stop có thể chặn completion khi được cấu hình. hcodex có verify loop tích hợp tiện dùng, nhưng tại snapshot được đánh giá nó không fail-closed. Cả hai đều cần cấu hình và kiểm chứng phù hợp trước khi xem verification là bắt buộc.

Tài liệu Claude cũng giới hạn rõ sandbox và checkpoint: không nên coi Bash sandbox là ranh giới bao phủ mọi hành vi, hoặc checkpoint là bản sao lưu đầy đủ cho mọi thay đổi từ shell/sub-agent. Không có cơ sở từ các tài liệu này để kết luận sản phẩm nào an toàn hơn trong mọi cấu hình.

Điểm hcodex có lợi thế rõ về thiết kế là source có thể kiểm tra và tùy biến, cùng định hướng chạy nhiều provider/model. Claude Code có lợi thế về hệ tính năng được tài liệu hóa cho workflow Claude; audit này không có source nội bộ để đối chiếu chất lượng implementation ở cùng mức.

## 7. Test và benchmark đã có

Audit viên đã báo cáo chạy các kiểm tra tập trung sau trong lần đánh giá ban đầu:

| Lệnh | Kết quả báo cáo |
|---|---|
| `python3 scripts/harness-tests/run.py -k HL- -k BN- --jobs 2` | 111 passed, 0 failed, 0 skipped |
| `cargo test -p codex-apply-patch --offline --lib hcodex -- --nocapture` | 35 passed, 0 failed; 67 filtered out |

Đây là kết quả do audit viên báo cáo, **không được chạy lại khi xuất tài liệu**. Không chạy full workspace build, toàn bộ Rust suite, benchmark provider thật mới, stress test session dài hay penetration test trong phạm vi đánh giá này.

`scripts/harness-bench/REPORT-2026-12-27-ab.md:31` ghi nhận tổng kết A/B **64/80 → 65/80**. DeepSeek vẫn đạt **6/20**; input tokens tăng khoảng 9%. Kết quả cho thấy có đo lường và báo cáo cả điểm chưa tốt, nhưng mức tăng nhỏ không đủ chứng minh ưu thế rộng.

`scripts/harness-bench/REPORT-2026-12-20-cross.md:6` mô tả so sánh chéo với Codex 0.121.0, bảy task × hai lần, trên Windows và không sandbox; kết quả 14/14 so với 13/14 không đủ để tổng quát hóa. Các khác biệt về phiên bản, model, prompt và môi trường có thể làm sai lệch so sánh.

CI và release workflow có các bước kiểm tra harness và binary, ví dụ `.github/workflows/hcodex-harness-ci.yml:127` và `.github/workflows/hcodex-release.yml:253`. Audit đã đọc cấu hình, nhưng không xác minh độc lập toàn bộ lượt chạy CI từ xa hoặc mọi release.

## 8. Ưu tiên cải thiện

1. **Context:** xử lý metadata thiếu theo hướng bảo thủ; thêm long-context regression và kiểm tra với provider thật.
2. **Tài nguyên:** giới hạn output verify trong lúc đọc, không đợi tiến trình kết thúc mới cắt; kiểm thử timeout, cancellation và process cleanup.
3. **Trust boundary:** làm rõ quyền của verify gate; ưu tiên sandbox/approval phù hợp hoặc isolation riêng cho project check.
4. **Contract verification:** phân biệt advisory với strict mode; trả trạng thái máy đọc được khi check không chạy, timeout hoặc thất bại.
5. **Change detection:** bổ sung kiểm thử cùng size/mtime và cơ chế phát hiện nội dung đáng tin cậy hơn.
6. **Đo lường:** so sánh các binary được pin phiên bản trên cùng task, model khả dụng, permission profile và môi trường; ghi rõ khác biệt không thể đồng nhất.

Các bài kiểm tra nên inject 429, stream ngắt, tool-call thiếu hoặc sai, patch mơ hồ, test fail, command treo, context overflow và resume sau interruption. Chỉ số cần có: task success, false completion, hành động không an toàn, token, latency, chi phí và tính đúng của resume.

## 9. Khi nào nên dùng?

- **Chọn hcodex** khi cần đa provider/model, muốn kiểm tra và sửa source, chấp nhận chi phí bảo trì fork và có thể tự quản lý môi trường chạy.
- **Chọn Codex gốc** khi ưu tiên nền upstream, giảm diện tích vá riêng và muốn dùng làm baseline để xác định lợi ích thực của hcodex.
- **Cân nhắc Claude Code** cho workflow tập trung vào Claude và hệ hooks/sub-agent được tài liệu hóa; vẫn cần cấu hình quyền và isolation phù hợp.
- **Với repo hoặc dữ liệu nhạy cảm:** không coi bất kỳ công cụ nào ở trên là bảo đảm tuyệt đối. Xác định trust boundary, dùng quyền tối thiểu, kiểm soát mạng/secrets và có backup hoặc Git độc lập.

## 10. Giới hạn và nguồn

Đây là review có chọn lọc, không bao phủ toàn bộ desktop app, proxy, dependencies hay mọi đường chạy. Không có kiểm định bảo mật độc lập, penetration test, so sánh runtime toàn diện hoặc kiểm chứng các thay đổi chưa commit. Các phát hiện suy luận cần được tái hiện và xác nhận trước khi lượng hóa mức ảnh hưởng.

Nguồn local chính: các đường dẫn source và test nêu trong từng mục; `HCODEX-DEV.md`, `HCODEX.md`, các báo cáo trong `scripts/harness-bench/`, và workflow trong `.github/workflows/`.

Nguồn tài liệu chính thức được nhóm nghiên cứu tham khảo:

```text
https://learn.chatgpt.com/docs/agent-approvals-security.md
https://code.claude.com/docs/en/how-claude-code-works.md
https://code.claude.com/docs/en/sandboxing.md
https://code.claude.com/docs/en/hooks.md
https://code.claude.com/docs/en/mcp.md
https://code.claude.com/docs/en/sub-agents.md
https://code.claude.com/docs/en/checkpointing.md
https://code.claude.com/docs/en/errors.md#automatic-retries
https://code.claude.com/docs/en/model-config.md
https://github.com/openai/codex/tree/4c7187ed9a402e1fa20b8833552154d6c04d877c
```

## 11. Trạng thái các phát hiện ở mục 5 (cập nhật 01/01/2027)

Phần này do người sửa code viết thêm, sau tài liệu gốc. Các mục 1–10 giữ nguyên như lúc đánh giá; số dòng
trong đó là của snapshot được đánh giá và không còn khớp với code hiện tại.

| Phát hiện | Trạng thái | Cụ thể |
|---|---|---|
| P1: context chưa biết bị coi là một triệu token | Đã sửa | Model mà provider không báo kích thước được tính là **200.000** token. Có test cho `/models` thiếu metadata. Chưa chạy một phiên dài tới gần giới hạn thật của một provider |
| P1: verify gate thu toàn bộ output rồi mới cắt | Đã sửa | Đọc hai luồng trong lúc lệnh chạy, giữ **64 KB cuối** của mỗi luồng; lệnh đã thoát mà còn tiến trình con giữ pipe thì đọc thêm 2 giây rồi thôi. Test: lệnh in vài MB (unit và `VG13`), tiến trình con để lại |
| P1: verify gate chạy ngoài sandbox và luồng duyệt | **Chưa đổi hành vi**, đã ghi rõ ranh giới | `HCODEX.md` và chú thích của module nói thẳng: lệnh đến từ config, nhưng thứ nó chạy có thể là file model vừa viết, nên cổng này không dành cho phiên mà sandbox là thứ giữ code của model. Chạy lệnh của cổng trong sandbox của phiên là hướng đúng và chưa làm (chưa thử được trên macOS và Linux từ máy phát triển) |
| P2: verify gate không fail-closed | Có chế độ strict, mặc định vẫn là khuyên | `[verify_gate] strict = true`: hết vòng mà còn đỏ, quá giờ hoặc không chạy được thì lượt là **lỗi**; `hcodex exec` thoát khác 0 và file của `-o` để trống. Test `VG11`, `VG12`. Chưa có trạng thái máy đọc được nào khác ngoài mã thoát và sự kiện lỗi của lượt |
| P2: phát hiện thay đổi dựa trên metadata | Đã sửa | So theo **nội dung** (sha1) từng file đang khác HEAD, tới 4 MB mỗi file và 64 MB mỗi lần so; vượt mức đó thì về lại cỡ và giờ sửa. Test cùng cỡ cùng giờ: unit và `VG14` |

Mục 8, ưu tiên 6 (đo lường trên binary được pin, cùng task và model): chưa làm. Các sửa ở trên mới được
chứng minh về cơ chế bằng test với provider giả; chưa có số liệu model thật cho bản này.
