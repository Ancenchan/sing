<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { SCALE_MAX_MIDI, SCALE_MIN_MIDI, visibleScaleMidis, yPercentForMidi } from '../audio/notes'
import type { PitchSample } from '../composables/usePitchSession'

const props = defineProps<{
  samples: PitchSample[]
  sampleVersion: number
  durationSec: number
  recording: boolean
  currentMidi: number | null
  minMidi: number | null
  maxMidi: number | null
}>()

const WINDOW_SECONDS = 30

const root = ref<HTMLDivElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
let observer: ResizeObserver | null = null

onMounted(() => {
  if (root.value) {
    observer = new ResizeObserver(draw)
    observer.observe(root.value)
  }
  draw()
})
watch(() => props.sampleVersion, draw)
onBeforeUnmount(() => observer?.disconnect())

function draw() {
  const el = canvas.value
  const box = root.value
  if (!el || !box) return
  const width = box.clientWidth
  const height = box.clientHeight
  if (width === 0 || height === 0) return

  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const pixelWidth = Math.round(width * dpr)
  const pixelHeight = Math.round(height * dpr)
  if (el.width !== pixelWidth || el.height !== pixelHeight) {
    el.width = pixelWidth
    el.height = pixelHeight
  }
  const ctx = el.getContext('2d')
  if (!ctx) return
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)

  // 横轴：30 秒固定窗口，不足 30 秒从 0 生长，超过后滚动
  const end = Math.max(WINDOW_SECONDS, props.durationSec)
  const start = end - WINDOW_SECONDS
  const xForTime = (t: number) => ((t - start) / WINDOW_SECONDS) * width
  const yForMidi = (m: number) => (yPercentForMidi(m) / 100) * height

  // 横网格线，与两侧刻度标签一致
  const forced: number[] = []
  if (props.currentMidi !== null) forced.push(props.currentMidi)
  if (props.minMidi !== null) forced.push(props.minMidi)
  if (props.maxMidi !== null) forced.push(props.maxMidi)
  const labelMidis = visibleScaleMidis(height, forced)

  ctx.lineWidth = 1
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)'
  for (const midi of labelMidis) {
    const y = Math.round(yForMidi(midi)) + 0.5
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.lineTo(width, y)
    ctx.stroke()
  }

  // 竖网格 + 秒数标签（每 5 秒）
  ctx.fillStyle = 'rgba(255, 255, 255, 0.35)'
  ctx.font = '11px system-ui, sans-serif'
  ctx.textAlign = 'center'
  const firstTick = Math.max(0, Math.ceil(start / 5) * 5)
  for (let t = firstTick; t <= end; t += 5) {
    const x = Math.round(xForTime(t)) + 0.5
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, height)
    ctx.stroke()
    ctx.fillText(`${t}s`, x, 14)
  }

  // 黄色轨迹：静音或超范围处断线，不跨段连接
  ctx.strokeStyle = '#f0c940'
  ctx.lineWidth = 2
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.beginPath()
  let drawing = false
  let lastX = 0
  let lastY = 0
  let hasLast = false
  for (const s of props.samples) {
    if (s.time < start) {
      drawing = false
      continue
    }
    if (s.midi === null || s.midi < SCALE_MIN_MIDI || s.midi > SCALE_MAX_MIDI) {
      drawing = false
      continue
    }
    const x = xForTime(s.time)
    const y = yForMidi(s.midi)
    if (!drawing) {
      ctx.moveTo(x, y)
      drawing = true
    } else {
      ctx.lineTo(x, y)
    }
    lastX = x
    lastY = y
    hasLast = true
  }
  ctx.stroke()

  // 当前检测位置圆点
  if (props.recording && hasLast) {
    ctx.fillStyle = '#f0c940'
    ctx.beginPath()
    ctx.arc(lastX, lastY, 4, 0, Math.PI * 2)
    ctx.fill()
  }
}
</script>

<template>
  <div ref="root" class="pitch-chart">
    <canvas ref="canvas"></canvas>
  </div>
</template>
