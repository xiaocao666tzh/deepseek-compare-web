import analyze from './api/analyze.js'
import probe from './api/probe.js'

function mount(server) {
  server.middlewares.use('/api/analyze', analyze)
  server.middlewares.use('/api/probe', probe)
}

export default {
  plugins: [{ name: 'probe', configureServer: mount, configurePreviewServer: mount }]
}