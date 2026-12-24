`yunet.f32`: the weights of YuNet, a small face detector by Shiqi Yu and others (MIT, see `LICENSE`).
It finds where faces are. It does not recognise anyone.

Made by `scripts/convert-yunet.py` from `face_detection_yunet_2023mar.onnx` in OpenCV Zoo (SHA-256
`8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4`): each convolution's weights then
bias, little-endian `f32`, in the order `crates/carousel-core/src/detect.rs` reads them. The landmark
branch is left out.
