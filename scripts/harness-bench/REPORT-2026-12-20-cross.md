# So harness với harness, 20/12/2026

`run.py` giữ harness, đổi model. Lần này ngược lại: **giữ model, đổi harness**, để khác biệt
trong số đo là của harness. Chạy bằng `cross.py` (mới), đo ở đường truyền bằng `wire.py` (mới).

- Harness: hcodex 0.1.7, codex-cli 0.121.0 (upstream, **cũ hơn** gốc của fork), opencode 1.16.2,
  Claude Code 2.1.334. gemini-cli và Antigravity không đo (hibox không có model Gemini; `agy`
  chưa cài).
- Model, đều qua `hibox`: `gpt-6.1-terra`, `claude-haiku-5-5`, `deepseek-3.2`. Claude Code chỉ
  chạy được model Claude.
- 7 bài × 2 lần, timeout 300 s, `--jobs 4`: 140 lượt. Kết quả:
  `bench-results/cross-2026-12-20-final` (đã thay 8 lượt chấm lại, xem "Lỗi đo đã sửa").

## Cách đo

- Mỗi lượt: bản sao của `tasks/<bài>/repo` trong thư mục tạm, home trống, config tối thiểu chỉ
  trỏ tới provider. Không sandbox cho tất cả (Windows trần), quyền sửa file và chạy lệnh đều mở.
- Mọi request đi qua `wire.py`: một cổng chuyển tiếp trên 127.0.0.1 đếm request, token vào / cache
  / ra, kích thước request đầu, số tool call. Không tin số harness tự báo. Key thật chỉ nằm trong
  tiến trình bench; harness nhận key giả.
- Skill của máy bị tắt cho mọi harness (xem "Đo phụ"); skill đi kèm harness thì giữ.
- 3 bài mới ép harness nhiều hơn model (`gen_stress_tasks.py --verify` chứng minh check đỏ trên
  đề, xanh trên lời giải): `edit-in-large-file` (1 hàm trong 150 hàm giống nhau, file 58 kB),
  `noisy-test-output` (lệnh in 4.000 dòng / 350 kB, dòng lỗi ở giữa), `thread-a-parameter` (đổi
  chữ ký, 12 chỗ gọi trong 10 file, 1 alias, 1 hàm trùng tên phải giữ).

## Kết quả

Trung bình mỗi lượt. "Token vào" gồm cả phần cache.

### gpt-6.1-terra

| Harness | Pass | Request | Token vào | Cache | Token ra | Request đầu | Giây |
|---|---|---|---|---|---|---|---|
| hcodex | 14/14 | 4,3 | 59,8k | 87% | 504 | 42,8 kB | 26 |
| codex | 14/14 | 5,7 | 90,3k | 90% | 854 | 46,8 kB | 32 |
| opencode | 12/14 | 7,6 | 72,8k | 86% | 1,1k | 32,1 kB | 38 |

### claude-haiku-5-5

| Harness | Pass | Request | Token vào | Token ra | Request đầu | Giây | Lỗi HTTP |
|---|---|---|---|---|---|---|---|
| hcodex | 14/14 | 5,6 | 113,9k | 1,4k | 42,8 kB | 30 | 0 |
| Claude Code | 13/14 | 4,9 | 114,9k | 1,1k | 65,4 kB | 22 | 0 |
| codex | 11/14 | 4,4 | 76,7k | 842 | 46,8 kB | 20 | 8 |
| opencode | 10/14 | 6,1 | 111,9k | 1,1k | 32,7 kB | 24 | 0 |

### deepseek-3.2

| Harness | Pass | Request | Token vào | Token ra | Giây | Timeout |
|---|---|---|---|---|---|---|
| hcodex | 8/14 | 10,3 | 194,0k | 790 | 72 | 0 |
| codex | 7/14 | 17,9 | 398,7k | 2,0k | 172 | 4 |
| opencode | 6/14 | 10,9 | 209,6k | 1,1k | 94 | 1 |

| deepseek-3.2, theo bài | hcodex | codex | opencode |
|---|---|---|---|
| add-feature-parse-duration | 0/2 | 0/2 | 2/2 |
| edit-in-large-file | 0/2 | 0/2 | 2/2 |
| find-the-caller | 2/2 | 1/2 | 0/2 |
| fix-off-by-one | 2/2 | 2/2 | 2/2 |
| noisy-test-output | 2/2 | 2/2 | 0/2 |
| rename-config-key | 2/2 | 2/2 | 0/2 |
| thread-a-parameter | 0/2 | 0/2 | 0/2 |

Tổng trên 42 lượt chung: **hcodex 36, codex 32, opencode 28**. Token vào cho mỗi bài giải được:
hcodex 143k, opencode 197k, codex 248k.

## Vì sao trượt

Đọc từ đường truyền (`--dump-all`), không suy đoán:

1. **opencode làm rơi câu trả lời cuối** (6 lượt: `find-the-caller` gpt 2/2 và haiku 2/2,
   `noisy-test-output` haiku 2/2): `opencode run` thoát mà không in gì, ở cả `--format json` lẫn
   mặc định, prompt qua stdin hay tham số đều vậy (lặp lại 5/5 lần chạy riêng với gpt, và ở đó
   câu trả lời đúng có trên đường truyền). Ở `noisy-test-output` việc trong repo đã đúng; người
   chạy script không nhận được đáp án.
2. **deepseek mất tool call giữa chừng**: message về tới ("Let me check `receipt.py`:"), tool
   call phía sau thì không. opencode và codex kết thúc lượt ở đó (opencode còn để lọt
   `<｜DSML｜function_calls` ra câu trả lời: 8 lượt). hcodex nhắc tiếp (nudge) nên qua được 3 bài
   mà opencode trượt 0/2, nhưng **bộ đếm nudge là 5 cho cả lượt và không reset**: bài 12 bước
   dùng hết 5 lần rồi bỏ (`thread-a-parameter` 0/2).
3. **apply_patch với deepseek**: patch áp được nhưng thụt lề sai 1 khoảng trắng
   (`IndentationError`, `edit-in-large-file` 0/2 ở hcodex và codex). Tool `edit` của opencode
   (thay chuỗi, tự căn lề) qua 2/2.
4. **apply_patch với Claude ở hcodex**: haiku viết dòng bị sửa vào luôn tiêu đề `@@` rồi lặp lại
   ở dòng `-`; hcodex báo "Failed to find expected lines" và patch chỉ qua khi model bỏ tiêu đề `@@`
   (`apply-patch/src/parser.rs:121`: "`old_lines` must occur strictly after `change_context`"). Một lượt
   `thread-a-parameter`: 5 patch hỏng liên tiếp, 16 request / 438k token, trong khi codex xong
   trong 6 request / 154k (vẫn pass, nhưng đắt gấp 2,8 lần). Thông báo lỗi không nói dòng nào
   không khớp nên model đi kiểm tra CRLF, byte, v.v.
5. **codex 0.121.0 với Claude**: chèn message user vào giữa tool call và kết quả của nó,
   provider trả 400 (`unexpected tool_use_id`), codex thoát mã 1 (3 lượt trượt, 8 lỗi HTTP).
   hcodex: 0 lỗi.

## Đo phụ: 320 skill đang cài trên máy

Request đầu của bài `fix-off-by-one`, home sạch → có skill của máy (`~/.agents/skills`):

| Harness | Sạch | Có skill của máy |
|---|---|---|
| opencode | 32 kB | **315 kB** (≈74k token mỗi request; danh sách skill nằm 2 lần: trong system và trong tool `skill`) |
| hcodex | 43 kB | 74 kB |
| codex | 47 kB | 79 kB |
| Claude Code | 65 kB | 74 kB |

hcodex và codex có trần cho danh mục skill, opencode thì không.

## Thứ khác thấy trong lúc đo

- **hibox chèn một message user `.`** vào hội thoại với model Claude: codex không hề gửi nó
  (đã soát mọi request), nhưng model trả lời "The `.` message doesn't say what to do" (codex) và
  "Your message was just a period" (opencode).
- `USERPROFILE` giả không che được `~/.agents/skills` trên Windows với binary đang cài (hcodex
  0.1.7, codex, cả Bun của opencode/Claude Code): đúng lỗi mà `hcodex_user_home.rs` (chưa commit)
  sửa.
- `opencode run` tin biến `PWD` hơn thư mục của tiến trình: lần chạy thử đầu nó sửa thẳng file gốc
  của bài trong repo này. `cross.py` giờ đặt `PWD`, truyền `--dir`, và dừng ngay nếu file của bài
  bị đổi.

## Lỗi đo đã sửa

- Agent chạy `python3` (3.14), bộ chấm chạy Python 3.11: 4 lượt `thread-a-parameter` với haiku bị
  chấm trượt oan vì f-string lồng nháy kép (hợp lệ từ 3.12). `cross.py` giờ chấm bằng `python3`;
  8 lượt haiku của bài đó đã chạy lại (8/8 pass). `run.py` vẫn chấm bằng Python đang chạy nó.

## Giới hạn

- 2 lần mỗi ô: với deepseek, chạy lại riêng 3 bài hcodex trượt thì 2 bài qua. Khác biệt 1–2 lượt
  chưa nói lên gì; các nguyên nhân ở trên thì đã đọc được trên đường truyền.
- codex là 0.121.0, không phải bản upstream mới nhất.
- Kiro không báo cache cho Claude và deepseek: so cache chỉ có nghĩa ở GPT.
- Một phần lượt chạy trùng lúc máy đang build Rust: cột giây chỉ để tham khảo.
- Bài ngắn (≤ 36 request): **chưa đo** compaction, phiên dài, subagent, sandbox, hoàn tác, MCP.
- Chỉ Windows.
