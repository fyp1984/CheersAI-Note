# CheersAI Note v0.6 独立语音 QA

> 历史测试记录，仅反映当时的构建和样本。当前版本请参阅 [rc21 说明](../../docs/RC21.md)。

2026-12-14 10:04 CST，macOS arm64。结论为暂不通过。依据工作区 00 PRD 第 95–96、125–126 行，核对 CONTRIBUTING、README 及 docs/README。协作中的源码和构建产物会变化，结果对应 results.log 首行的 speech 库及当时前端。

## 复现与判定

在源码根运行 `bash tests/qa_voice/run.sh`。本次失败项会使脚本返回 1。需已有 macOS arm64 debug speech rlib、原生依赖、桌面 TypeScript、ffmpeg、本地模型、对齐运行时和瘦包。脚本读取现有库，不重编项目。比较修复时先确认库对应待测源码。测试不启动服务。

- public.wav 来自 tests/fixtures/streaming-zh.json 指定版本的 1.wav，经 hf-mirror.com 获取。原站超时，镜像文件与仓库固定 SHA-256 一致。仅使用公开语音及合成语音。推理全程本地。
- a.wav、b.wav 用 macOS Tingting 分句合成，ffmpeg 转单声道 16 kHz PCM。中间插入 1 秒零样本，尾部加 0.5 秒，另转 48 kHz。每 20 ms 喂入真实 SpeechLane，起始偏移 1370 ms。精确文本和第二句切入点 ±200 ms 为本次回归标准。
- build.sh 从 replay.rs 抽取实际 WAV 编码函数。ui.cjs 转译实际录音和播放 Hook，模拟 React 状态、IPC、Web Audio，单独提取 Editor.tsx 的匹配表达式。前端逻辑 7 通过、4 失败。若实现改为按行 ID 定位，需要同步替换匹配探针。

## 关键证据

|检查|结果|
|---|---|
|真人录音 5.10 秒|第一种、第二种、ALWAYS 均命中，有中间结果。RMS −24.87 dBFS，峰值 12677，零满幅样本。没有完整金标，不推算真人字错率。|
|两句离线转写|16 和 48 kHz 同样把“今天上午我们讨论项目进度”识别为“今天今天上午我们讨论项目进度度”。“明天下午三点开会”正确。合计插入 3 字，样本字错率 3/20。|
|连续主轨及自动切分|两种采样率均输出两段。扣除偏移后第二段起点 3594 ms，比第二个文件边界 3617.44 ms 早 23.44 ms。整轨 6.118375 秒，含停顿。仅证明 VAD 自动分段，未验证手动剪切或跨次录音的音频合并。|
|音质和播放逻辑|两种采样率均 −18.80 dBFS，峰值分别 20391、20558，无满幅样本。WAV 解码与输入 PCM 逐字节相等。48 kHz 播放缓冲逐样本一致，暂停状态定位后播放从 3.6 秒开始，播放中跳转至 1.2 秒通过。|
|离线词级对齐|仓库独立 alignment-zh 夹具“今天开始培训学习”四词八个边界最大绝对误差 9 ms，阈值 200 ms。|
|文字匹配失败|唯一句正确。两句共享前 12 字时，选择第二句得到 0.1 秒，预期 3.6 秒。同一段含两句时也只返回首句。Editor.tsx 取整段 textContent 并用 find 首次命中，未用点击字符位置。|
|追加失败|useRecording.ts 暂停后清空 blocks，flush 只从当前 blocks 重建 lines。恢复后正文两句都在，锚点仅剩 [3600]，丢失 100 ms。停止再 seed 并追加第三句，正文三句均在，锚点仅剩一个。|

优先让每条转写保存稳定 ID、所属音轨和起止时间，暂停及追加时保留映射，按实际点击的句子定位。复测时还要覆盖旧笔记重开和暂停间隔。ASR 重字需对比同一输入在流式和整句解码中的差异，目前不能归因于采集硬件。

## 模型和分发

- models/manifest.json 中 Zipformer、词表、Silero VAD、中文对齐共 10 个文件哈希全部通过。未检查无关 embedding。alignment-runtime 能执行离线 worker。
- scripts/build-slim.sh 使用 models.slim.bundle.json，仅附带 align_worker.py。已有 app Resources 为图标和 scripts。dmg-slim 下约 12 MB 的 arm64 DMG 经 hdiutil verify 通过。另有约 1.5 GB 的旧 dmg，scripts/build.sh 使用全量配置。校验不证明镜像与当前源码一致。
- capture.rs 调试版直读仓库 models，发布版依赖组件解析。core/components/mod.rs 按本地资源、已安装目录、包内资源查找，仅凭路径存在声明已安装。空目录可能误报。桌面 components.rs 的 component_install 只 probe_url 并忽略 sha256，另有独立校验命令。未实际下载安装组件或验证发布下载地址。瘦包开箱离线能力不能由开发机验证推断。

## 未覆盖项

未使用私人数据、真实麦克风或系统录音，未启动应用、访问 5199 或安装镜像。未穿透设备采集、加密存取、Tauri IPC、WebView 和扬声器链路。用户反馈的无法出声仍待真机验证。音量与无损往返也无法排除设备噪声。
