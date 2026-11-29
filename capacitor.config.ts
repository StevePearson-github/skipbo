import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'org.thepearsonfamily.skipbo',
  appName: 'Skip-Bo',
  webDir: 'build/web',
  backgroundColor: '#08201f',
  // online play: allow plain ws:// to a desktop hosting on the local network
  server: { cleartext: true },
  android: { allowMixedContent: true },
}

export default config
