const { readFile, mkdir, writeFile } = require('node:fs/promises');
const { isIPv4 } = require('node:net');
const path = require('node:path');
const { withAppBuildGradle, withDangerousMod } = require('expo/config-plugins');

module.exports = ({ config }) => {
  const certificatePath = process.env.QUICKLIFT_LAN_CA;
  if (!certificatePath) return config;

  const endpoint = new URL(process.env.EXPO_PUBLIC_API_URL || '');
  if (endpoint.protocol !== 'https:' || !isIPv4(endpoint.hostname)) {
    throw new Error('An HTTPS URL with the laptop IPv4 address is required for a QuickLift Wi-Fi build.');
  }

  config = withAppBuildGradle(config, (mod) => {
    const section = /\nandroid\.buildTypes\.create\('wifiTrial'\) \{[^}]+\}\n(?:tasks\.configureEach \{[\s\S]*?\n\}\n)?/;
    const definition = `
android.buildTypes.create('wifiTrial') {
    initWith android.buildTypes.release
    matchingFallbacks = ['release']
    signingConfig android.signingConfigs.debug
    minifyEnabled false
    shrinkResources false
}
tasks.configureEach {
    if (name == 'createBundleWifiTrialJsAndAssets') {
        inputs.property('quickliftWifiApiUrl', providers.environmentVariable('EXPO_PUBLIC_API_URL').orElse(''))
    }
}
`;
    const current = mod.modResults.contents;
    mod.modResults.contents = section.test(current) ? current.replace(section, definition) : current + definition;
    return mod;
  });

  return withDangerousMod(config, ['android', async (mod) => {
    const variant = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'wifiTrial');
    const raw = path.join(variant, 'res', 'raw');
    const xml = path.join(variant, 'res', 'xml');
    await Promise.all([mkdir(raw, { recursive: true }), mkdir(xml, { recursive: true })]);
    const certificate = await readFile(certificatePath, 'utf8');
    if (!/^-----BEGIN CERTIFICATE-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END CERTIFICATE-----\s*$/.test(certificate)) {
      throw new Error('Provide the Wi-Fi CA public certificate in PEM format.');
    }
    await Promise.all([
      writeFile(path.join(raw, 'quicklift_lan_ca.pem'), certificate),
      writeFile(path.join(xml, 'quicklift_lan_security.xml'), `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <domain-config cleartextTrafficPermitted="false">
        <domain includeSubdomains="false">${endpoint.hostname}</domain>
        <trust-anchors><certificates src="@raw/quicklift_lan_ca" /></trust-anchors>
    </domain-config>
</network-security-config>
`),
      writeFile(path.join(variant, 'AndroidManifest.xml'), `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:networkSecurityConfig="@xml/quicklift_lan_security" />
</manifest>
`),
    ]);
    return mod;
  }]);
};
