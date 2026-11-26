import { readdirSync, unlinkSync } from 'node:fs';

const publicDirectory = new URL('../public/', import.meta.url);
const legacyPwaArtifact = /^(?:sw\.js(?:\.map)?|workbox-[^/]+\.js(?:\.map)?)$/;

for (const entry of readdirSync(publicDirectory, { withFileTypes: true })) {
    if (entry.isFile() && legacyPwaArtifact.test(entry.name)) {
        unlinkSync(new URL(entry.name, publicDirectory));
    }
}
