# Third-party notices

흙캡 설치본은 행정망 등 오프라인 환경에서 동작하도록 아래 런타임을 함께 배포합니다. 흙캡 자체 소스는 MIT 라이선스이며, 아래 구성요소는 각 라이선스를 따릅니다.

## FFmpeg 8.0.1

- Project: https://ffmpeg.org/
- Windows build: https://github.com/GyanD/codexffmpeg/releases/tag/8.0.1
- Build scripts and corresponding source instructions: https://github.com/GyanD/codexffmpeg
- License: the bundled Essentials build reports GPL-enabled components and is distributed under the applicable FFmpeg/GPL terms.
- The complete license text shipped by the Windows build is included under `runtime/licenses/FFmpeg-build-LICENSE.txt`.

FFmpeg and FFprobe are separate executables invoked through files and standard input/output. They are not linked into the MIT-licensed 흙캡 executable.

## whisper.cpp b4938

- Project: https://github.com/ggml-org/whisper.cpp
- Windows x64 release: https://github.com/ggml-org/whisper.cpp/releases/tag/b4938
- License: MIT
- License text: `runtime/licenses/whisper.cpp-MIT-LICENSE.txt`
- The `small-q5_1` multilingual model is not bundled. It is downloaded only when the user starts local transcription and is stored under the user's local application data.

## Python 3.11.9

- Project: https://www.python.org/
- License: Python Software Foundation License
- License text: `runtime/licenses/Python-3.11.9-LICENSE.txt`

## NumPy 2.2.6

- Project: https://numpy.org/
- License: BSD-3-Clause
- License files are preserved in the bundled Python package metadata.

## OpenCV Python Headless 4.13.0.90

- Project: https://opencv.org/
- License: Apache-2.0
- License files and bundled third-party notices are preserved in the Python wheel contents.

## Pillow 12.3.0

- Project: https://python-pillow.org/
- License: HPND
- License files are preserved in the bundled Python package metadata.

## Microsoft Edge WebView2 Runtime

- Project and distribution terms: https://developer.microsoft.com/microsoft-edge/webview2/
- The Windows installer embeds Microsoft's offline WebView2 installer so that installation does not require internet access. WebView2 remains serviced according to Microsoft's terms and update policy.
