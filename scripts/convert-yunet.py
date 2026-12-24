#!/usr/bin/env python3
"""ONNX -> assets/faces/yunet.f32 (see assets/faces/README.md). No dependencies.

Usage: python3 scripts/convert-yunet.py face_detection_yunet_2023mar.onnx assets/faces/yunet.f32
"""
import hashlib
import struct
import sys

SHA256 = "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"
# The last 6 convolutions are the landmark branch, which the app does not use.
KEEP = 47


def fields(b):
    """(field number, value) of one protobuf message."""
    i = 0

    def varint():
        nonlocal i
        r = s = 0
        while True:
            c = b[i]
            i += 1
            r |= (c & 127) << s
            s += 7
            if c < 128:
                return r

    while i < len(b):
        key = varint()
        f, wire = key >> 3, key & 7
        if wire == 0:
            yield f, varint()
        elif wire == 2:
            n = varint()
            yield f, b[i : i + n]
            i += n
        else:
            n = {5: 4, 1: 8}[wire]
            yield f, b[i : i + n]
            i += n


def first(message, number):
    return next((v for f, v in fields(message) if f == number), None)


def main(source, target):
    model = open(source, "rb").read()
    if hashlib.sha256(model).hexdigest() != SHA256:
        sys.exit("not the model this was written for")
    graph = first(model, 7)
    raw, convs = {}, []
    for f, v in fields(graph):
        if f == 5:  # initializer: name, raw_data
            raw[first(v, 8)] = first(v, 9)
        elif f == 1 and first(v, 4) == b"Conv":
            convs.append([x for g, x in fields(v) if g == 1])
    out = b"".join(raw[c[1]] + raw[c[2]] for c in convs[:KEEP])
    open(target, "wb").write(out)
    print(len(convs), "convolutions,", len(out), "bytes")


if __name__ == "__main__":
    main(*sys.argv[1:])
