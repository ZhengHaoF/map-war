import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'
import Icons from 'unplugin-icons/vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue(), vueDevTools(), Icons({ compiler: 'vue3' })],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    // Vite 8 (Rolldown)：用 rolldownOptions.output.codeSplitting 做 vendor 分包，
    // 不用已弃用的 rollupOptions/manualChunks（会产生 deprecation warning）。
    // 路径分隔符用 [\\/] 兼容 Windows；pnpm 下实际路径为 .pnpm/<pkg>@…/node_modules/<pkg>/…，
    // 仍可被下面的正则命中。依赖默认 includeDependenciesRecursively:true，
    // 故 @pixi/*、@vue/* 等传递依赖会随 pixi/vue-vendor 一并进对应 chunk，减少循环 chunk。
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'pixi',
              test: /node_modules[\\/]pixi\.js[\\/]/,
              priority: 20,
            },
            {
              name: 'vue-vendor',
              test: /node_modules[\\/](?:vue|pinia|vue-router)[\\/]/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
  server: {
    port: 5715,
    // 显式绑定 IPv4 回环：不设时按 localhost 解析，在本机只绑到 ::1，而本机连 ::1 会被拒绝(EACCES)，
    // 导致 localhost/127.0.0.1/frp 转发全都打不开；绑 127.0.0.1 后浏览器访问 localhost 会自动回落到 IPv4
    host: '127.0.0.1',
    // frp 穿透域名访问本地 dev server 需显式放行（Vite 6 起默认仅信任 localhost，防 DNS rebinding）
    // 前导点 = 放行 infocloud.top 下所有子域名，换 frp 机器（frp2/frp3…）不用改配置
    allowedHosts: ['.infocloud.top'],
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
})
