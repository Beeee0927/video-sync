// ==UserScript==
// @name         腾讯视频同步工具
// @namespace    http://tampermonkey.net/
// @version      2025-12-31.3
// @author       You
// @match        https://v.qq.com/x/cover/*
// @grant        GM_addStyle
// @grant        GM_getResourceText
// @grant        unsafeWindow
// @require      https://unpkg.com/vue@3.2.47/dist/vue.global.prod.js
// @require      data:application/javascript,window.Vue=Vue;
// @require      https://unpkg.com/element-plus@2.3.8/dist/index.full.js
// @resource     ELEMENT_CSS https://unpkg.com/element-plus@2.3.8/dist/index.css
// @require      https://cdn.socket.io/4.6.0/socket.io.min.js
// ==/UserScript==

;(function () {
  'use strict'

  // const socketUrl = 'http://localhost:3000'
  const socketUrl = 'http://115.190.136.187:3000'

  const startCheck = () => {
    if (typeof Vue === 'undefined') return
    try {
      const css = GM_getResourceText('ELEMENT_CSS')
      GM_addStyle(css)
    } catch (e) {}
    window.Vue = Vue
    window.ElementPlus = ElementPlus
    if (typeof unsafeWindow !== 'undefined') unsafeWindow.Vue = Vue
  }
  startCheck()

  const myCss = `
    #remote-sync-root { position: fixed; top: 0; left: 0; z-index: 99999; pointer-events: none; width: 100vw; height: 100vh; }

    .sync-bubble {
        position: fixed;
        pointer-events: auto;
        box-shadow: 0 4px 12px rgba(0,0,0,0.15);
        z-index: 100000;
        user-select: none;
        -webkit-user-select: none;
        -webkit-touch-callout: none;
        touch-action: none;
        transition: transform 0.2s, box-shadow 0.2s;
    }

    .sync-bubble.dragging {
        transition: none !important;
        cursor: grabbing !important;
        transform: scale(1.1);
        opacity: 0.9;
    }

    /* 只有在非拖拽且关闭状态下，才允许 hover 放大 */
    .sync-bubble:hover { transform: scale(1.1); }

    .sync-panel {
        position: fixed;
        width: 280px;
        pointer-events: auto;
        z-index: 100000;
        /* 移除 transition 动画，防止乱飞 */
    }
  `
  GM_addStyle(myCss)

  if (document.getElementById('remote-sync-root')) return
  const div = document.createElement('div')
  div.id = 'remote-sync-root'
  document.body.append(div)

  let isRemoteSync = false
  let syncTimer = null
  let videoEl = null

  const findActiveVideo = () => {
    const videos = document.querySelectorAll('video')
    return Array.from(videos).find(
      (v) =>
        v.style.visibility !== 'hidden' &&
        v.style.zIndex !== '-1' &&
        v.currentSrc.length > 0 &&
        v.duration > 60
    )
  }

  const socket = io(socketUrl, {
    transports: ['websocket'],
    autoConnect: false
  })

  const { createApp, ref, reactive, onMounted, computed, nextTick } = Vue

  const App = {
    template: `
        <div class="app-container">
            <el-button
                ref="bubbleRef"
                type="primary"
                circle
                size="large"
                class="sync-bubble"
                :class="{ 'dragging': isDragging }"
                :style="bubbleStyle"

                @mousedown="handleMouseDown"

                @touchstart.prevent="handleTouchStart"
                @touchmove.prevent="handleTouchMove"
                @touchend="handleTouchEnd"
                @contextmenu.prevent
            >
                <span style="font-weight:bold; font-size:12px">{{ connected ? '已连' : '同步' }}</span>
            </el-button>

            <el-card v-if="panelVisible" class="sync-panel" shadow="always" :style="panelStyle">
                <template #header>
                    <div style="display: flex; justify-content: space-between; align-items: center;">
                        <span>📺 远程同步助手</span>
                        <el-button plain type="danger" @click="panelVisible = false" style="width: 24px; height: 24px; padding: 0; display: flex; align-items: center; justify-content: center;">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                <line x1="18" y1="6" x2="6" y2="18"></line>
                                <line x1="6" y1="6" x2="18" y2="18"></line>
                            </svg>
                        </el-button>
                    </div>
                </template>

                <el-form @submit.prevent>
                    <el-form-item label="连接状态">
                         <el-tag :type="connected ? 'success' : 'info'">{{ statusText }}</el-tag>
                    </el-form-item>

                    <el-button
                        :type="connected ? 'danger' : 'primary'"
                        @click="handleConnect"
                        style="width: 100%"
                    >
                        {{ connected ? '断开连接' : '一键连接' }}
                    </el-button>

                    <div v-if="connected">
                        <div style="margin-top: 15px; display: flex; gap: 5px;">
                            <el-input
                                v-model="msgInput"
                                placeholder="发个消息..."
                                @keydown.enter.prevent="handleSendMsg"
                            />
                            <el-button type="primary" @click="handleSendMsg">发送</el-button>
                        </div>

                        <div style="margin-top:10px; background: #f4f4f5; padding: 10px; border-radius: 4px;">
                            <div style="font-size:12px; color:#666;">
                                视频源: <span :style="{color: hasVideo ? '#67C23A' : '#F56C6C'}">{{ hasVideo ? '已捕获' : '未找到' }}</span>
                            </div>
                            <div style="font-size:12px; color:#909399; margin-top:5px;">
                                {{ lastEvent }}
                            </div>
                        </div>
                    </div>
                </el-form>
            </el-card>
        </div>
    `,
    setup() {
      // 🔴 改动1：默认关闭，防止初始 CSS 未计算好导致乱飞
      const panelVisible = ref(false)

      const connected = ref(false)
      const hasVideo = ref(false)
      const statusText = ref('未连接')
      const lastEvent = ref('等待操作...')
      const msgInput = ref('')
      const bubbleRef = ref(null)

      const pos = reactive({ x: 0, y: 0 })
      const isInitialized = ref(false)
      const isDragging = ref(false)
      const isLocked = ref(false) // 新增：是否锁定拖拽

      const bubbleStyle = computed(() => {
        if (!isInitialized.value) return { right: '20px', top: '40%' }
        return {
          left: pos.x + 'px',
          top: pos.y + 'px',
          right: 'auto',
          // 锁定或非拖拽时用 pointer，拖拽时用 grabbing
          cursor: isDragging.value ? 'grabbing' : 'pointer'
        }
      })

      const panelStyle = computed(() => {
        let left = pos.x - 290
        let top = pos.y
        if (left < 10) left = pos.x + 60
        return { left: left + 'px', top: top + 'px' }
      })

      // === 拖拽逻辑 ===
      let startX = 0,
        startY = 0
      let offsetX = 0,
        offsetY = 0
      let movedDist = 0
      const DRAG_THRESHOLD = 10

      const initDrag = (clientX, clientY, target) => {
        movedDist = 0
        startX = clientX
        startY = clientY

        // 🔴 改动2：如果面板打开，进入锁定模式 (只允许点击关闭，禁止拖拽)
        if (panelVisible.value) {
          isLocked.value = true
          isDragging.value = false
        } else {
          isLocked.value = false
          isDragging.value = true
        }

        const rect = target.getBoundingClientRect()
        offsetX = clientX - rect.left
        offsetY = clientY - rect.top
      }

      const processMove = (clientX, clientY) => {
        // 🔴 改动3：如果是锁定模式，直接不处理移动逻辑
        if (isLocked.value || !isDragging.value) return

        const deltaX = Math.abs(clientX - startX)
        const deltaY = Math.abs(clientY - startY)
        movedDist = Math.max(deltaX, deltaY)

        let newX = clientX - offsetX
        let newY = clientY - offsetY

        const maxX = window.innerWidth - 50
        const maxY = window.innerHeight - 50
        newX = Math.max(0, Math.min(newX, maxX))
        newY = Math.max(0, Math.min(newY, maxY))

        pos.x = newX
        pos.y = newY
      }

      const finishDrag = () => {
        // 🔴 改动4：点击判定
        // 1. 如果是锁定模式(面板开着)，只要点击了就关闭
        // 2. 如果是拖拽模式(面板关着)，只有移动距离很小才打开
        if (isLocked.value) {
          // 处于打开状态，点击即关闭
          if (movedDist < DRAG_THRESHOLD) {
            panelVisible.value = false
          }
        } else {
          // 处于关闭状态，点击即打开
          if (movedDist < DRAG_THRESHOLD) {
            panelVisible.value = true
          }
        }

        isDragging.value = false
        isLocked.value = false
      }

      // --- Mouse Events ---
      const handleMouseDown = (e) => {
        initDrag(e.clientX, e.clientY, e.currentTarget)
        document.addEventListener('mousemove', onMouseMove)
        document.addEventListener('mouseup', onMouseUp)
      }
      const onMouseMove = (e) => processMove(e.clientX, e.clientY)
      const onMouseUp = () => {
        finishDrag()
        document.removeEventListener('mousemove', onMouseMove)
        document.removeEventListener('mouseup', onMouseUp)
      }

      // --- Touch Events ---
      const handleTouchStart = (e) => {
        const touch = e.touches[0]
        initDrag(touch.clientX, touch.clientY, e.currentTarget)
      }
      const handleTouchMove = (e) => {
        const touch = e.touches[0]
        processMove(touch.clientX, touch.clientY)
      }
      const handleTouchEnd = () => {
        finishDrag()
      }

      // ...Socket 和 业务逻辑...
      const emitAction = (type) => {
        if (!connected.value || isRemoteSync) return
        videoEl = findActiveVideo()
        if (!videoEl) return
        lastEvent.value = `发送：${type}`
        socket.emit('action', {
          type: type,
          currentTime: videoEl.currentTime,
          rate: videoEl.playbackRate
        })
      }

      const handleSendMsg = () => {
        if (!msgInput.value.trim()) return
        if (!connected.value) return ElementPlus.ElMessage.warning('请先连接')
        socket.emit('action', { type: 'chat', text: msgInput.value })
        ElementPlus.ElMessage.success('已发送：' + msgInput.value)
        msgInput.value = ''
      }

      const bindEvents = () => {
        videoEl = findActiveVideo()
        if (!videoEl) {
          hasVideo.value = false
          return
        }
        hasVideo.value = true
        videoEl.onplay = null
        videoEl.onpause = null
        videoEl.onseeked = null
        videoEl.onplay = () => emitAction('play')
        videoEl.onpause = () => emitAction('pause')
        videoEl.onseeked = () => emitAction('seek')
      }

      const handleConnect = () => {
        if (!connected.value) {
          statusText.value = '连接中...'
          socket.connect()
        } else {
          socket.disconnect()
        }
      }

      onMounted(() => {
        nextTick(() => {
          const el = document.querySelector('.sync-bubble')
          if (el) {
            const rect = el.getBoundingClientRect()
            pos.x = rect.left
            pos.y = rect.top
            isInitialized.value = true
          }
        })

        setInterval(() => {
          const v = findActiveVideo()
          hasVideo.value = !!v
          if (v && v !== videoEl && connected.value) bindEvents()
        }, 2000)

        socket.on('connect', () => {
          connected.value = true
          statusText.value = '已连接'
          ElementPlus.ElMessage.success('连接成功，已加入房间')
          socket.emit('join', {})
          bindEvents()
        })

        socket.on('disconnect', () => {
          connected.value = false
          statusText.value = '已断开'
          hasVideo.value = false
        })

        function formatTime(seconds) {
          const totalSeconds = Math.floor(seconds)
          const h = Math.floor(totalSeconds / 3600)
          const m = Math.floor((totalSeconds % 3600) / 60)
          const s = totalSeconds % 60
          const pad = (num) => num.toString().padStart(2, '0')
          return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
        }

        socket.on('sync-video', (data) => {
          if (data.type === 'chat') {
            ElementPlus.ElMessage({
              message: '对方说：' + data.text,
              type: 'warning',
              duration: 5000,
              showClose: true
            })
            return
          }

          videoEl = findActiveVideo()
          if (!videoEl) return

          console.log('收到同步:', data)
          lastEvent.value = `接收：${data.type}`
          isRemoteSync = true
          if (syncTimer) clearTimeout(syncTimer)

          if (Math.abs(videoEl.currentTime - data.currentTime) > 1.5) {
            videoEl.currentTime = data.currentTime
            if (data.type === 'seek') {
              ElementPlus.ElMessage.success('对方跳转到了：' + formatTime(data.currentTime))
            }
          }
          if (data.type === 'pause') {
            videoEl.pause()
            ElementPlus.ElMessage('对方暂停了')
          } else if (data.type === 'play') {
            videoEl.play()
            ElementPlus.ElMessage.success('对方播放了')
          }
          if (data.rate && videoEl.playbackRate !== data.rate) {
            videoEl.playbackRate = data.rate
            ElementPlus.ElMessage.info(`倍速同步：${data.rate}x`)
          }

          syncTimer = setTimeout(() => {
            isRemoteSync = false
          }, 600)
        })
      })

      return {
        panelVisible,
        connected,
        hasVideo,
        statusText,
        lastEvent,
        msgInput,
        bubbleStyle,
        panelStyle,
        bubbleRef,
        isDragging,
        handleMouseDown,
        handleConnect,
        handleSendMsg,
        handleTouchStart,
        handleTouchMove,
        handleTouchEnd
      }
    }
  }

  const app = createApp(App)
  app.use(ElementPlus, { zIndex: 10000 })
  app.mount('#remote-sync-root')
})()
