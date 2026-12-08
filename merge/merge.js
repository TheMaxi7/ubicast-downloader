import { FFmpeg } from '../lib/ffmpeg/index.js';

var statusEl = document.getElementById('status');

function setStatus(text) {
    statusEl.textContent = text;
}

// fetch into a Blob while showing how many MB have arrived so far
async function download(url, label) {
    var response = await fetch(url);
    if (!response.ok) {
        throw new Error(label + ' request failed: HTTP ' + response.status);
    }

    var total = Number(response.headers.get('Content-Length')) || 0;
    var reader = response.body.getReader();
    var chunks = [];
    var received = 0;

    while (true) {
        var result = await reader.read();
        if (result.done) {
            break;
        }
        chunks.push(result.value);
        received += result.value.length;
        var mb = (received / 1048576).toFixed(1);
        setStatus('Downloading ' + label + '… ' + mb + ' MB' + (total ? ' (' + Math.round(received / total * 100) + '%)' : ''));
    }

    return new Blob(chunks);
}

async function run() {
    var oid = new URLSearchParams(location.search).get('oid');
    var stored = await chrome.storage.session.get('videos');
    var video = (stored.videos || {})[oid];

    if (!video || !video.audio) {
        throw new Error('Video not found. Play it again and reopen the extension popup.');
    }

    document.getElementById('title').textContent = video.title;
    document.title = 'Merging: ' + video.title;

    // highest resolution among the video formats
    var best = null;
    for (var index in video.formats) {
        var format = video.formats[index];
        if (format != 'audio' && (!best || video[format].height > video[best].height)) {
            best = format;
        }
    }

    var videoBlob = await download(video[best].url, 'video (' + best + ')');
    var audioBlob = await download(video.audio.url, 'audio');

    setStatus('Loading ffmpeg…');
    var ffmpeg = new FFmpeg();
    ffmpeg.on('progress', function(event) {
        setStatus('Merging… ' + Math.max(0, Math.min(100, Math.round(event.progress * 100))) + '%');
    });
    await ffmpeg.load({
        coreURL: chrome.runtime.getURL('lib/ffmpeg-core/ffmpeg-core.js'),
        wasmURL: chrome.runtime.getURL('lib/ffmpeg-core/ffmpeg-core.wasm')
    });

    // WORKERFS reads the inputs straight from the Blobs instead of copying them into wasm memory
    await ffmpeg.createDir('/in');
    await ffmpeg.mount('WORKERFS', {blobs: [{name: 'video.mp4', data: videoBlob}, {name: 'audio.mp3', data: audioBlob}]}, '/in');

    setStatus('Merging…');
    var exitCode = await ffmpeg.exec(['-i', '/in/video.mp4', '-i', '/in/audio.mp3', '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-shortest', 'out.mp4']);
    if (exitCode != 0) {
        throw new Error('ffmpeg failed with exit code ' + exitCode);
    }

    var data = await ffmpeg.readFile('out.mp4');
    ffmpeg.terminate();

    var link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([data.buffer], {type: 'video/mp4'}));
    link.download = video.title.replace(/[\\/:*?"<>|]/g, '_') + '.mp4';
    link.click();

    setStatus('Done. If the download did not start, ');
    link.textContent = 'click here';
    statusEl.appendChild(link);
}

run().catch(function(err) {
    console.error(err);
    setStatus('Error: ' + err.message);
});
