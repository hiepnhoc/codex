# Provider nexus: model nào hợp với hcodex, 21/12/2026

Provider `nexus` trên một hibox chạy từ xa, 66 id trong danh sách. Chỉ đo các id trong danh sách đó.
Binary hcodex build ngày 21/12 từ `f65c064a24`. Cấu hình bench là bản sao `config.toml` và
`AGENTS.md` thật của máy, thêm block provider (do `probe.py --home` dựng).

Vòng 2 đo đủ 21 model, 210 attempt. Lần chạy bị cắt một lần ở attempt 117 (kết nối chết, sáu
attempt hết 600 giây không có token); sáu attempt đó được bỏ và chạy lại bằng `--resume`. Bản
trước khi chạy lại nằm ở `results.before-resume.jsonl` trong thư mục kết quả.

## Dò model

66 id = 26 model gốc + 40 router. Trong 26 model gốc:

| Kết quả | Model |
|---|---|
| Gọi được tool (21) | xem bảng vòng 1 |
| 404, chưa triển khai | `gpt-oss-120b`, `inkling` |
| 400 cả khi không có tool | `rune` |
| Không phải model chat | `qwen3-embedding-8b`, `qwen3-reranker-8b` |

40 router chưa đo: mỗi router trỏ về một model gốc, đo model gốc trước.

## Vòng 1: 4 task cơ bản, mỗi task 1 lần

Thư mục: `bench-results/2026-12-21T13-58-58-nexus-r1`.

| Model | Pass | Token / attempt | Giây | Tool call |
|---|---|---|---|---|
| deepseek-v4p1-flash | 4/4 | 16 k | 14 | 3.2 |
| deepseek-v4p1-flash-1017 | 4/4 | 17 k | 16 | 3.5 |
| deepseek-v4p1-flash-1214 | 4/4 | 18 k | 22 | 5.0 |
| ember-1 | 4/4 | 54 k | 23 | 3.0 |
| glm-5p3 | 4/4 | 11 k | 31 | 3.0 |
| glm-5p3-flash | 4/4 | 47 k | 31 | 3.2 |
| hy4-flash | 4/4 | 21 k | 25 | 4.5 |
| inkling-2-mini | 4/4 | 20 k | 12 | 2.8 |
| inkling-2-small | 3/4 | 40 k | 225 | 3.5 |
| kimi-k3 | 4/4 | 48 k | 18 | 3.0 |
| kimi-k3p1-pro | 4/4 | 30 k | 21 | 3.5 |
| minimax-m3 | 4/4 | 18 k | 39 | 7.2 |
| minimax-m3p1-flash | 4/4 | 35 k | 25 | 4.0 |
| minimax-m4 | 4/4 | 16 k | 20 | 4.2 |
| minimax-m4-1209 | 4/4 | 5 k | 19 | 3.2 |
| muse-spark-open | 4/4 | 24 k | 15 | 3.2 |
| nemotron-3-ultra-nvfp4 | 4/4 | 59 k | 85 | 8.0 |
| nemotron-lightning-3p5-30b-a3b | 4/4 | 59 k | 39 | 12.2 |
| qwen3p8-2p4t-a95b | 4/4 | 47 k | 24 | 6.5 |
| qwen3p8-max | 4/4 | 48 k | 33 | 3.8 |
| qwen4-max | 4/4 | 53 k | 15 | 3.5 |

20 trên 21 model qua hết. Bậc này chỉ trả lời câu "model có chạy được trong hcodex không", không
xếp hạng được. `inkling-2-small` rớt `find-the-caller` và chậm gấp mười các model khác.

## Vòng 2: 5 task khó, mỗi task 2 lần

Thư mục: `bench-results/2026-12-21T14-59-04-nexus-r2-hard`. Ba task lập trình
(`fix-cross-module-bug`, `implement-from-spec`, `root-cause-from-logs`), hai task nghiên cứu
(`trace-config-flow`, `docs-synthesis`). Bộ chấm có ca ẩn. Xếp theo số pass rồi theo giây.

| Model | cross-module | from-spec | root-cause | trace-config | docs-synth | Pass | Giây | Token | Tool call |
|---|---|---|---|---|---|---|---|---|---|
| muse-spark-open | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ | 10/10 | 19 | 32 k | 3.4 |
| ember-1 | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ | 10/10 | 22 | 33 k | 3.5 |
| deepseek-v4p1-flash-1017 | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ | 10/10 | 25 | 16 k | 6.4 |
| deepseek-v4p1-flash-1214 | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ | 10/10 | 26 | 18 k | 6.0 |
| deepseek-v4p1-flash | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ | 10/10 | 28 | 16 k | 5.2 |
| qwen4-max | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ | 10/10 | 29 | 55 k | 4.9 |
| qwen3p8-max | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ | 10/10 | 40 | 40 k | 4.6 |
| minimax-m4-1209 | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ | 10/10 | 56 | 8 k | 4.6 |
| nemotron-3-ultra-nvfp4 | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ | 10/10 | 58 | 66 k | 12.6 |
| hy4-flash | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ | 10/10 | 61 | 27 k | 8.5 |
| qwen3p8-2p4t-a95b | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ | 10/10 | 107 | 50 k | 12.2 |
| minimax-m3 | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ | 10/10 | 115 | 27 k | 8.9 |
| inkling-2-small | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ | 10/10 | 195 | 35 k | 3.1 |
| inkling-2-mini | ✓✓ | ✓✗ | ✓✓ | ✓✓ | ✓✓ | 9/10 | 13 | 14 k | 3.9 |
| kimi-k3p1-pro | ✗✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ | 9/10 | 35 | 29 k | 4.6 |
| minimax-m4 | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✗✓ | 9/10 | 58 | 12 k | 5.6 |
| glm-5p3 | ✓✓ | ✓✗ | ✓✓ | ✓✓ | ✗✓ | 8/10 | 23 | 8 k | 5.2 |
| kimi-k3 | ✓✓ | ✓✓ | ✓✓ | ✓✓ | ✗✗ | 8/10 | 66 | 41 k | 3.1 |
| minimax-m3p1-flash | ✗✓ | ✓✓ | ✓✓ | ✗✓ | ✗✓ | 7/10 | 39 | 39 k | 4.2 |
| glm-5p3-flash | ✓✓ | ✗✓ | ✗✓ | ✓✓ | ✓✗ | 7/10 | 112 | 42 k | 12.6 |
| nemotron-lightning-3p5-30b-a3b | ✓✗ | ✓✓ | ✗✗ | ✗✓ | ✓✓ | 6/10 | 133 | 71 k | 29.3 |

193 trên 210 attempt qua. 13 model đạt 10/10, nên bậc này tách được nhóm cuối bảng nhưng chưa
tách được nhóm đầu: ở nhóm đầu chỉ còn tốc độ và token để phân biệt.

Các lần rớt, đọc từ bộ chấm:

- `docs-synthesis`: `kimi-k3` (2 lần), `glm-5p3`, `glm-5p3-flash`, `minimax-m3p1-flash` sai đúng
  một con số, giới hạn upload của gói Team ở EU. Đáp án là 600, họ trả 640 hoặc 650: lấy số cũ,
  bỏ sót một lần đổi trong changelog. `minimax-m4` một lần tính đúng 600 trong câu trả lời nhưng
  không ghi `answers.json`.
- `implement-from-spec`: `glm-5p3` và `inkling-2-mini` mỗi model một lần để lịch bận ngoài giờ làm
  việc kéo dài khoảng trống tới 18:00 thay vì 17:00. Test có sẵn qua, ca ẩn rớt.
- `fix-cross-module-bug`: `kimi-k3p1-pro` và `minimax-m3p1-flash` mỗi model một lần sửa
  `parse_cents` xong thì không nhận số nguyên `'5'`. `nemotron-lightning` một lần sửa bằng
  `round()`, là làm tròn về số chẵn, trong khi README đòi làm tròn nửa lên.
- `root-cause-from-logs`: `nemotron-lightning` rớt cả hai lần, sửa sai chỗ nên job trùng vẫn chạy.
- `trace-config-flow`: `minimax-m3p1-flash` trả đúng biến nhưng sai số (200), `nemotron-lightning`
  trả sai cả biến.
- `glm-5p3-flash`: một lần hỏng luôn test có sẵn, một lần đổi tên hằng `DEDUPE_WINDOW_S` nên code
  khác gọi tới không còn.

## Đánh giá

| Nhóm | Model | Lý do |
|---|---|---|
| Dùng hằng ngày, cả lập trình lẫn nghiên cứu | `deepseek-v4p1-flash` (cả ba bản), `muse-spark-open`, `ember-1`, `qwen4-max` | 10/10, 19–29 giây. deepseek tốn ít token nhất nhóm (16–18 k); `qwen4-max` tốn nhiều nhất (55 k) |
| Đúng, chậm hơn | `qwen3p8-max`, `minimax-m4-1209`, `nemotron-3-ultra-nvfp4`, `hy4-flash` | 10/10, 40–61 giây. `minimax-m4-1209` chỉ 8 k token mỗi task; `nemotron-3-ultra` 66 k và 12.6 tool call |
| Đúng, quá chậm để ngồi chờ | `qwen3p8-2p4t-a95b`, `minimax-m3`, `inkling-2-small` | 10/10 nhưng 107–195 giây mỗi task. Hợp việc chạy nền |
| Việc nhỏ, cần nhanh | `inkling-2-mini` | Nhanh nhất (13 giây), 9/10; sửa file bằng shell, không dùng patch |
| Dùng được, có lần sai | `kimi-k3p1-pro`, `minimax-m4`, `glm-5p3` | 8–9/10, mỗi lần rớt ở một chỗ khác. `glm-5p3` rẻ token (8 k) |
| Lập trình được, tổng hợp tài liệu kém | `kimi-k3` | Lập trình 6/6, `docs-synthesis` 0/2 |
| Không nên dùng cho agent | `minimax-m3p1-flash`, `glm-5p3-flash`, `nemotron-lightning-3p5-30b-a3b` | 6–7/10. `glm-5p3-flash` sửa hỏng code đang chạy; `nemotron-lightning` 29 tool call mỗi task và rớt cả hai lần tìm nguyên nhân từ log |
| Không dùng được | `gpt-oss-120b`, `inkling`, `rune` | 404 hoặc 400 từ provider |

Mỗi ô chỉ có 2 lần đo, nên chênh 1 attempt (9/10 so với 10/10) chưa đủ để nói model này hơn
model kia. Thứ đo được chắc: ba model cuối bảng tách khỏi nhóm 10/10, `kimi-k3` rớt
`docs-synthesis` cả hai lần, `nemotron-lightning` rớt `root-cause-from-logs` cả hai lần.

## Điều cần biết khi đọc số

- Cột "tool errors" trong `summary.md` đếm lệnh shell trả mã khác 0, ví dụ `git diff` trong thư mục
  không phải git, hoặc `cat` một đường dẫn không có. Không phải lỗi giao thức tool call.
- Giây là thời gian cả phiên qua một hibox từ xa, gồm cả lúc provider xếp hàng; cùng một model có
  thể lệch nhiều giữa hai lần (ví dụ `minimax-m4` 33 và 110 giây).
- Chưa đo: vòng lặp lại để tách nhóm 10/10, task khó hơn nữa, và 40 router.
