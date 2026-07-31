# Codemote-Whisper

这是一个 Windows / macOS 通用的 Chrome Manifest V3 扩展：

- Windows 可捕获整机系统音频，macOS 可捕获带音频的 Chrome 标签页；
- 连接本机或远程 WhisperLiveKit WebSocket；
- 按约 34 个英文词聚合阅读段落，最多 3 句 / 52 词 / 20 秒，并结合短停顿与说话人变化保持中英逐段对齐；
- 原文与译文完整对应后才写入字幕历史，模型解释、提示词和“翻译中”内容不会进入正式记录；
- “字幕”历史页向上滚动后会冻结当前位置，可通过“回到最新”恢复自动跟随；
- 使用 Document Picture-in-Picture 创建跨标签页、可置顶的字幕窗；
- 悬浮窗默认跟随最新两段，同时保留最近 10 段供滚动查看；
- 悬浮窗和设置页均可调整背景透明度，调整结果会自动保存；
- 在控制窗口内直接消费一次性的屏幕共享授权，避免跨页面传递导致采集失败；
- 内置可复制的运行日志，记录共享授权、音频轨道、WebSocket 和录音器状态；
- 音频只发送到本机 WhisperLiveKit。

## 安装

1. 先在作为服务端的电脑上启动 WhisperLiveKit。
   Windows 整合安装可运行 `Start-WhisperLiveKit-LoL.cmd`、
   `Start-WhisperLiveKit-NBA.cmd` 或 `Start-WhisperLiveKit-General.cmd`。
2. 在 Chrome 打开 `chrome://extensions`。
3. 开启右上角“开发者模式”。
4. 点击“加载已解压的扩展程序”，选择本目录：
   `D:\AI\WhisperLiveKit\chrome-extension`
5. 把“Codemote-Whisper”固定到 Chrome 工具栏。

## 使用

1. 点击扩展图标，打开独立控制窗口。
2. 点击“开始捕获”。
3. Windows 上，网易云、游戏或其他桌面应用请选择“整个屏幕”，并勾选
   “同时共享系统音频”。macOS 上请选择正在播放声音的 Chrome 标签页。
4. 点击“悬浮字幕”。字幕窗会保持在其他网页和多数桌面应用上方。
5. 悬浮窗内可切换原文/翻译并调整字号。

关闭扩展控制窗口时，后台音频捕获会一并停止。

如启动失败，展开控制窗口中的“运行日志”，点击“复制日志”即可提供完整的
扩展端诊断信息。

## 兼容性

- Chrome 116 或更高版本；
- Windows 上“整个屏幕 + 共享系统音频”可捕获扬声器/耳机正在播放的声音；
- macOS 上需要在“系统设置 → 隐私与安全性 → 屏幕与系统音频录制”中允许
  Google Chrome；Chrome 不能直接提供其他桌面应用的整机音频，需使用
  BlackHole 等虚拟音频设备或将媒体放到 Chrome 标签页播放；
- 后端需使用 MediaRecorder/WebM 输入模式，不能以 `--pcm-input` 启动。

## 远程连接

本项目的 Windows 启动脚本已将 WhisperLiveKit 监听地址设为
`0.0.0.0:8000`。`0.0.0.0` 仅用于服务端监听，不能填入扩展的 WebSocket
地址。

在另一台电脑的扩展“设置”中填写服务端真实地址，例如：

```text
ws://192.168.1.20:8000/asr
```

如果误填为 `http://192.168.1.20:8000/`，扩展会自动转换为上面的
WebSocket 地址并补全 `/asr`。

首次连接远程地址时，Chrome 会询问是否允许扩展访问该主机。局域网连接还需
允许服务端电脑的防火墙 TCP 8000 入站。若从公网访问，推荐通过 VPN 或带鉴权
的 HTTPS 反向代理使用 `wss://`；不要直接把未鉴权的 8000 端口暴露到互联网。

## 本地界面预览

通过任意静态服务器打开 `control.html?preview=1`，无需扩展权限即可查看模拟字幕。
