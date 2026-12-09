const manifest = chrome.runtime.getManifest();

document.getElementById("name")!.textContent = manifest.name;
document.getElementById("version")!.textContent = `Version ${manifest.version}`;
