// Writes PNG frames from an MP4 using macOS AVFoundation. Usage: swift gif-frames.swift <mp4> <out dir> <fps> <width>
import AVFoundation
import AppKit
let url = URL(fileURLWithPath: CommandLine.arguments[1])
let outDir = CommandLine.arguments[2]
let fps = Double(CommandLine.arguments[3])!
let width = CGFloat(Double(CommandLine.arguments[4])!)
let asset = AVURLAsset(url: url)
let gen = AVAssetImageGenerator(asset: asset)
gen.requestedTimeToleranceBefore = .zero
gen.requestedTimeToleranceAfter = .zero
gen.maximumSize = CGSize(width: width, height: 10000)
let dur = CMTimeGetSeconds(asset.duration)
var i = 0
var t = 0.0
while t < dur - 0.01 {
  let time = CMTime(seconds: t, preferredTimescale: 600)
  if let cg = try? gen.copyCGImage(at: time, actualTime: nil) {
    let rep = NSBitmapImageRep(cgImage: cg)
    let data = rep.representation(using: .png, properties: [:])!
    try! data.write(to: URL(fileURLWithPath: String(format: "%@/f%04d.png", outDir, i)))
    i += 1
  }
  t += 1.0 / fps
}
print("frames", i, "duration", dur)
