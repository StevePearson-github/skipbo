import { startServer } from './server'

// Standalone multiplayer server: `node out/server/index.js` (PORT sets the port).
const port = Number(process.env.PORT) || undefined
startServer({ port, log: (m) => console.log(new Date().toISOString(), m) }).catch((e) => {
  console.error(e)
  process.exit(1)
})
