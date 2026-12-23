# Blueprint AI capability checks

This report records the owner-supervised synthetic attempts and any pending checks.
Model and screening quality remain unevaluated.

Input receipt SHA-256 is `3cb28a2a9eaa26fb6275f32a88f4396586b266e22cb86818385384b6a3314cd3`.

## This computer · tool_call

- Role and kind are `generator` and `openai_compatible`.
- Endpoint is `http://127.0.0.1:1234/v1/chat/completions`.
- Requested model is `qwen/qwen4-35b-a3b`.
- Configured version label is unset.
- Launch is `4474ee82-30f5-41ad-b353-6b0e7f6f4ca5`.
- Capability verification is verified. Connectivity is verified. Usage is reported.
- Outcome is `verified`.

| Attempt | Outcome | Model match | Input / output tokens | Reserved tokens |
| --- | --- | --- | --- | --- |
| 1 | ok | matched | 220 / 131 | 3134 |

## This computer · structured_output

- Role and kind are `generator` and `openai_compatible`.
- Endpoint is `http://127.0.0.1:1234/v1/chat/completions`.
- Requested model is `qwen/qwen4-35b-a3b`.
- Configured version label is unset.
- Launch is `8da6f68c-1232-4b4a-b43a-8e814f7110e4`.
- Capability verification is verified. Connectivity is verified. Usage is reported.
- Outcome is `verified`.

| Attempt | Outcome | Model match | Input / output tokens | Reserved tokens |
| --- | --- | --- | --- | --- |
| 1 | ok | matched | 61 / 105 | 3101 |

## This computer · decision_choice

- Role and kind are `screener` and `local_decisions`.
- Endpoint is `http://127.0.0.1:8009/v1/systemone`.
- Requested model is `kev-4b`.
- Configured version label is unset.
- Launch is `8e8a4bcd-2915-44ac-bd82-23107b2e27a3`.
- Capability verification is verified. Connectivity is verified. Usage is reported.
- Outcome is `verified`.

| Attempt | Outcome | Model match | Input / output tokens | Reserved tokens |
| --- | --- | --- | --- | --- |
| 1 | ok | matched | 329 / 86 | 2842 |

## TypeSafe · decision_choice

- Role and kind are `screener` and `typesafe_jev`.
- Endpoint is `https://api.typesafe.ai/v1/systemone`.
- Requested model is `jev-1.14.0`.
- Configured version label is unset.
- Launch is `db57949b-ede4-4541-a6e7-e1b93831c655`.
- Capability verification is verified. Connectivity is verified. Usage is reported.
- Outcome is `verified`.

| Attempt | Outcome | Model match | Input / output tokens | Reserved tokens |
| --- | --- | --- | --- | --- |
| 1 | ok | matched | 641 / 60 | 2846 |

## Allocation

| Provider | Requests | Reserved tokens |
| --- | --- | --- |
| This computer | 3 / 20 | 9077 / 200000 |
| TypeSafe | 1 / 20 | 2846 / 200000 |

| Launch | Requests | Body bytes | Settled token charge |
| --- | --- | --- | --- |
| 4474ee82-30f5-41ad-b353-6b0e7f6f4ca5 | 1 / 1 | 574 / 41943040 | 351 / 40000 |
| 8da6f68c-1232-4b4a-b43a-8e814f7110e4 | 1 / 1 | 541 / 41943040 | 166 / 40000 |
| 8e8a4bcd-2915-44ac-bd82-23107b2e27a3 | 1 / 1 | 1818 / 41943040 | 415 / 40008 |
| db57949b-ede4-4541-a6e7-e1b93831c655 | 1 / 1 | 1822 / 41943040 | 701 / 40008 |
