<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { midiToNoteName, visibleScaleMidis, yPercentForMidi } from '../audio/notes'

const props = defineProps<{
  currentMidi: number | null
  playingMidi: number | null
  minMidi: number | null
  maxMidi: number | null
}>()
const emit = defineEmits<{ select: [midi: number] }>()

const root = ref<HTMLElement | null>(null)
const height = ref(360)
let observer: ResizeObserver | null = null

onMounted(() => {
  if (root.value) {
    height.value = root.value.clientHeight
    observer = new ResizeObserver((entries) => {
      height.value = entries[0].contentRect.height
    })
    observer.observe(root.value)
  }
})
onBeforeUnmount(() => observer?.disconnect())

const midis = computed(() => {
  const forced: number[] = []
  if (props.currentMidi !== null) forced.push(props.currentMidi)
  if (props.minMidi !== null) forced.push(props.minMidi)
  if (props.maxMidi !== null) forced.push(props.maxMidi)
  return visibleScaleMidis(height.value, forced)
})

function isCurrent(midi: number): boolean {
  return props.currentMidi !== null && Math.round(props.currentMidi) === midi
}
</script>

<template>
  <div ref="root" class="note-scale" aria-label="音高刻度，点击播放标准音">
    <button
      v-for="midi in midis"
      :key="midi"
      type="button"
      class="note-label"
      :class="{ current: isCurrent(midi), playing: props.playingMidi === midi }"
      :style="{ top: yPercentForMidi(midi) + '%' }"
      :title="`播放 ${midiToNoteName(midi)} 标准音`"
      @click="emit('select', midi)"
    >
      {{ midiToNoteName(midi) }}
    </button>
  </div>
</template>
