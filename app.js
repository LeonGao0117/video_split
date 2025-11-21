const { FFmpeg } = window.FFmpegWASM;
const MAX_SIZE = 5 * 1024 * 1024; // 5MB

let ffmpeg = null;
let processedVideos = [];
let originalFileName = '';

// DOM 元素
const uploadArea = document.getElementById('uploadArea');
const fileInput = document.getElementById('fileInput');
const fileInfo = document.getElementById('fileInfo');
const fileName = document.getElementById('fileName');
const fileSize = document.getElementById('fileSize');
const progressContainer = document.getElementById('progressContainer');
const progressFill = document.getElementById('progressFill');
const progressText = document.getElementById('progressText');
const results = document.getElementById('results');
const resultsList = document.getElementById('resultsList');
const downloadAllBtn = document.getElementById('downloadAllBtn');
const resetBtn = document.getElementById('resetBtn');
const errorMessage = document.getElementById('errorMessage');

// 事件监听
uploadArea.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', handleFileSelect);
downloadAllBtn.addEventListener('click', downloadAll);
resetBtn.addEventListener('click', reset);

// 拖拽上传
uploadArea.addEventListener('dragover', (e) => {
    e.preventDefault();
    uploadArea.classList.add('drag-over');
});

uploadArea.addEventListener('dragleave', () => {
    uploadArea.classList.remove('drag-over');
});

uploadArea.addEventListener('drop', (e) => {
    e.preventDefault();
    uploadArea.classList.remove('drag-over');
    const files = e.dataTransfer.files;
    if (files.length > 0) {
        handleFile(files[0]);
    }
});

// 处理文件选择
function handleFileSelect(e) {
    const file = e.target.files[0];
    if (file) {
        handleFile(file);
    }
}

// 显示错误消息
function showError(message) {
    errorMessage.textContent = message;
    errorMessage.classList.add('show');
    setTimeout(() => {
        errorMessage.classList.remove('show');
    }, 5000);
}

// 格式化文件大小
function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

// 更新进度
function updateProgress(percent, text) {
    progressFill.style.width = percent + '%';
    progressText.textContent = text;
}

// 处理文件
async function handleFile(file) {
    if (!file.type.startsWith('video/')) {
        showError('请上传视频文件！');
        return;
    }

    originalFileName = file.name.replace(/\.[^/.]+$/, '');
    
    // 显示文件信息
    fileName.textContent = file.name;
    fileSize.textContent = formatSize(file.size);
    fileInfo.classList.add('show');

    // 隐藏结果和错误
    results.classList.remove('show');
    errorMessage.classList.remove('show');
    processedVideos = [];

    // 开始处理
    await processVideo(file);
}

// 初始化 FFmpeg
async function loadFFmpeg() {
    if (ffmpeg) return;
    
    try {
        ffmpeg = new FFmpeg();
        await ffmpeg.load({
            coreURL: 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.4/dist/umd/ffmpeg-core.js',
            wasmURL: 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.4/dist/umd/ffmpeg-core.wasm',
        });
    } catch (error) {
        console.error('FFmpeg 加载失败:', error);
        throw new Error('视频处理库加载失败，请刷新页面重试');
    }
}

// 处理视频
async function processVideo(file) {
    progressContainer.classList.add('show');
    updateProgress(0, '正在初始化...');

    try {
        // 加载 FFmpeg
        await loadFFmpeg();
        updateProgress(10, '视频处理库加载完成');

        const fileSize = file.size;
        
        if (fileSize <= MAX_SIZE) {
            // 文件已经小于5MB，无需处理
            updateProgress(100, '视频大小符合要求，无需处理');
            processedVideos.push({
                name: file.name,
                size: fileSize,
                blob: file
            });
            showResults();
        } else {
            // 尝试压缩
            updateProgress(20, '正在压缩视频...');
            const compressed = await compressVideo(file);
            
            if (compressed.size <= MAX_SIZE) {
                // 压缩后符合要求
                updateProgress(100, '压缩完成');
                processedVideos.push({
                    name: originalFileName + '_compressed.mp4',
                    size: compressed.size,
                    blob: compressed
                });
                showResults();
            } else {
                // 需要切分
                updateProgress(50, '压缩后仍超过5MB，正在切分视频...');
                await splitVideo(compressed);
            }
        }
    } catch (error) {
        console.error('处理失败:', error);
        showError('视频处理失败: ' + error.message);
        progressContainer.classList.remove('show');
    }
}

// 压缩视频
async function compressVideo(file) {
    const inputName = 'input.mp4';
    const outputName = 'output.mp4';
    
    // 读取文件
    const fileData = await file.arrayBuffer();
    await ffmpeg.writeFile(inputName, new Uint8Array(fileData));
    
    // 压缩参数：降低比特率和分辨率
    await ffmpeg.exec([
        '-i', inputName,
        '-vf', 'scale=iw*0.75:ih*0.75',  // 缩小到75%
        '-b:v', '800k',  // 视频比特率
        '-b:a', '64k',   // 音频比特率
        '-movflags', '+faststart',
        outputName
    ]);
    
    // 读取输出
    const data = await ffmpeg.readFile(outputName);
    const blob = new Blob([data.buffer], { type: 'video/mp4' });
    
    // 清理
    await ffmpeg.deleteFile(inputName);
    await ffmpeg.deleteFile(outputName);
    
    return blob;
}

// 切分视频
async function splitVideo(file) {
    const inputName = 'input.mp4';
    
    // 读取文件
    const fileData = await file.arrayBuffer();
    await ffmpeg.writeFile(inputName, new Uint8Array(fileData));
    
    // 获取视频时长
    let duration = 0;
    ffmpeg.on('log', ({ message }) => {
        const match = message.match(/Duration: (\d{2}):(\d{2}):(\d{2})/);
        if (match) {
            duration = parseInt(match[1]) * 3600 + parseInt(match[2]) * 60 + parseInt(match[3]);
        }
    });
    
    await ffmpeg.exec(['-i', inputName, '-f', 'null', '-']);
    
    if (duration === 0) {
        throw new Error('无法获取视频时长');
    }
    
    // 计算需要切分成几段
    const targetSize = MAX_SIZE * 0.9; // 留10%余量
    const estimatedSegments = Math.ceil(file.size / targetSize);
    const segmentDuration = Math.floor(duration / estimatedSegments);
    
    // 切分视频
    for (let i = 0; i < estimatedSegments; i++) {
        const startTime = i * segmentDuration;
        const outputName = `output_${i}.mp4`;
        
        updateProgress(
            50 + (i / estimatedSegments) * 50,
            `正在切分视频 ${i + 1}/${estimatedSegments}...`
        );
        
        await ffmpeg.exec([
            '-i', inputName,
            '-ss', startTime.toString(),
            '-t', segmentDuration.toString(),
            '-c', 'copy',
            '-movflags', '+faststart',
            outputName
        ]);
        
        const data = await ffmpeg.readFile(outputName);
        const blob = new Blob([data.buffer], { type: 'video/mp4' });
        
        processedVideos.push({
            name: `${originalFileName}_part${i + 1}.mp4`,
            size: blob.size,
            blob: blob
        });
        
        await ffmpeg.deleteFile(outputName);
    }
    
    // 清理
    await ffmpeg.deleteFile(inputName);
    
    updateProgress(100, '切分完成');
    showResults();
}

// 显示结果
function showResults() {
    progressContainer.classList.remove('show');
    results.classList.add('show');
    
    resultsList.innerHTML = '';
    
    processedVideos.forEach((video, index) => {
        const item = document.createElement('div');
        item.className = 'result-item';
        
        const info = document.createElement('div');
        info.className = 'result-info';
        
        const name = document.createElement('div');
        name.className = 'result-name';
        name.textContent = video.name;
        
        const size = document.createElement('div');
        size.className = 'result-size';
        size.textContent = formatSize(video.size);
        
        info.appendChild(name);
        info.appendChild(size);
        
        const btn = document.createElement('button');
        btn.className = 'download-btn';
        btn.textContent = '下载';
        btn.onclick = () => downloadVideo(video);
        
        item.appendChild(info);
        item.appendChild(btn);
        resultsList.appendChild(item);
    });
}

// 下载单个视频
function downloadVideo(video) {
    const url = URL.createObjectURL(video.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = video.name;
    a.click();
    URL.revokeObjectURL(url);
}

// 下载所有视频
function downloadAll() {
    processedVideos.forEach(video => {
        setTimeout(() => downloadVideo(video), 100);
    });
}

// 重置
function reset() {
    fileInput.value = '';
    fileInfo.classList.remove('show');
    progressContainer.classList.remove('show');
    results.classList.remove('show');
    errorMessage.classList.remove('show');
    processedVideos = [];
    originalFileName = '';
}
