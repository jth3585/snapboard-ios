import { readFileSync, readdirSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
const app = 'ios/App/App'
const read = (path) => readFileSync(path, 'utf8')
const project = read(app + '.xcodeproj/project.pbxproj')
const config = JSON.parse(read(join(app, 'capacitor.config.json')))
const version = JSON.parse(read('package.json')).version
const plist = read(join(app, 'Info.plist'))
const camera = read(join(app, 'SnapCamera.swift'))
const bridge = read(join(app, 'SnapPlugin.swift'))
for (const file of readdirSync(app).filter((f) => f.endsWith('.swift'))) {
  assert.ok(project.includes(file + ' in Sources'), file)
}
assert.equal(project.split('MARKETING_VERSION = ' + version + ';').length, 3)
assert.equal(project.split('PRODUCT_BUNDLE_IDENTIFIER = ' + config.appId + ';').length, 3)
assert.match(project, /PrivacyInfo.xcprivacy in Resources/)
assert.match(plist, /NSCameraUsageDescription/)
assert.match(plist, /NSPhotoLibraryAddUsageDescription/)
assert.doesNotMatch(plist, /NSAllowsArbitraryLoads|NSMicrophoneUsageDescription/)
assert.match(bridge, /registerPluginInstance\(SnapCamera\(\)\)/)
assert.match(bridge, /@objc func haptic\(/)
assert.match(bridge, /let pluginMethods[^\n]*"haptic"/)
assert.doesNotMatch(camera, /PHPhotoLibrary|UIImageWriteToSavedPhotosAlbum/)
for (const action of ['start', 'stop', 'layout', 'zoom', 'focus', 'sample', 'shoot']) {
  assert.ok(camera.includes('@objc func ' + action + '('))
}
assert.match(camera, /CIPerspectiveCorrection/)
assert.match(camera, /AVCaptureVideoDataOutput/)
const web = join(app, 'public')
const entry = read(join(web, 'index.html')).match(/src="\/(assets\/[\w-]+\.js)"/)?.[1]
assert.ok(entry && existsSync(join(web, entry)))
const code = read(join(web, entry))
assert.match(code, /SnapCamera/)
assert.ok(code.includes('햅틱 피드백'))
assert.ok(code.includes('자동 크롭') && code.includes('일반 촬영'))
assert.ok(code.includes('릴레이 서버 연결'))
for (const name of readdirSync(web, { recursive: true })) {
  if (!/\.(js|json|html)$/.test(name)) continue
  const data = read(join(web, name))
  assert.doesNotMatch(
    data,
    /-----BEGIN (RSA )?PRIVATE KEY|FCM_NEXT_SERVICE_ACCOUNT_JSON|\.iam\.gserviceaccount\.com|firebase-adminsdk/,
  )
}
const cap = JSON.parse(read('node_modules/@capacitor/ios/package.json')).version
assert.ok(read('ios/App/CapApp-SPM/Package.swift').includes('exact: "' + cap + '"'))
console.log('iOS ' + version + ' / Capacitor ' + cap + ' / camera, relay and bundled resources OK')
