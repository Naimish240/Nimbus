import numpy as np

# We want a function in JS to generate perlin/simplex noise for clouds.
# But I will just write the React code to do it.

# Let's create a JS snippet to generate fractal noise canvas.
js_code = """
function generateCloudCanvas(width, height, coverFrac) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    
    // Simple 2D value noise for clouds
    const size = width;
    const data = new Float32Array(size * size);
    
    // Generate white noise
    for(let i=0; i<data.length; i++) data[i] = Math.random();
    
    // Smooth noise function
    function smoothNoise(x, y, scale) {
        let ix = Math.floor(x / scale), iy = Math.floor(y / scale);
        let fx = (x / scale) - ix, fy = (y / scale) - iy;
        
        let ix1 = (ix + 1) % (size/scale), iy1 = (iy + 1) % (size/scale);
        
        let v00 = data[iy * size + ix] || 0;
        let v10 = data[iy * size + ix1] || 0;
        let v01 = data[iy1 * size + ix] || 0;
        let v11 = data[iy1 * size + ix1] || 0;
        
        // Smoothstep interpolation
        fx = fx * fx * (3 - 2 * fx);
        fy = fy * fy * (3 - 2 * fy);
        
        let vx0 = v00 * (1 - fx) + v10 * fx;
        let vx1 = v01 * (1 - fx) + v11 * fx;
        
        return vx0 * (1 - fy) + vx1 * fy;
    }
    
    // Fractal noise
    function fbm(x, y) {
        let v = 0;
        let amp = 0.5;
        let scale = 128;
        for (let i = 0; i < 6; i++) {
            v += smoothNoise(x, y, scale) * amp;
            amp *= 0.5;
            scale /= 2;
        }
        return v;
    }
    
    const imgData = ctx.createImageData(width, height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let val = fbm(x, y);
            // Threshold based on coverFrac
            // coverFrac is 0 to 1. If 1, all white. If 0, all transparent.
            // val is roughly 0.2 to 0.8
            // Let's map it:
            let alpha = 0;
            let cloudThresh = 1.0 - coverFrac; // 0.0 to 1.0
            
            // Adjust thresholding so coverFrac = 0.5 means 50% clouds
            let vNorm = (val - 0.2) / 0.6; // approx 0 to 1
            if (vNorm > cloudThresh) {
                let intensity = (vNorm - cloudThresh) / (1 - cloudThresh); // 0 to 1
                alpha = Math.min(255, intensity * 255 * 1.5);
            }
            
            let idx = (y * width + x) * 4;
            imgData.data[idx] = 255;
            imgData.data[idx+1] = 255;
            imgData.data[idx+2] = 255;
            imgData.data[idx+3] = alpha;
        }
    }
    ctx.putImageData(imgData, 0, 0);
    return canvas.toDataURL("image/png");
}
"""
