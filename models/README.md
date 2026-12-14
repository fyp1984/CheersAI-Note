# 本地模型

开发脚本和打包脚本在启动前逐文件校验 SHA-256。校验失败时保留原文件并终止。权重不入库。安装包从已校验的文件中复制模型，运行时无需联网下载。

清单中的 Zipformer 文件固定到同一上游提交。Silero VAD 固定到发布资产的 SHA-256。BGE-small-zh 的条目将在 M1.6 接入。运行 `python3 scripts/fetch_models.py --check` 可离线核查本地文件。

rc6 在本地资源根的 models/sensevoice/ 下使用 model.int8.onnx 和 tokens.txt。运行 python3 scripts/fetch_models.py --check 验证。权重不入库、不随瘦包分发。完整性验证未通过则保留流式识别并提示。
