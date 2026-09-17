import time
from fastapi import Request
from starlette.middleware.base import BaseHTTPMiddleware
from fastapi.responses import JSONResponse

class IPRateLimitMiddleware(BaseHTTPMiddleware):
    def __init__(self, app, requests_per_minute=100):
        super().__init__(app)
        self.requests_per_minute = requests_per_minute
        self.ip_data = {}
        
    async def dispatch(self, request: Request, call_next):
        # We try to get the real IP from X-Forwarded-For if it's behind a proxy/Docker/Cloudflare
        client_ip = request.client.host
        x_forwarded_for = request.headers.get("x-forwarded-for")
        if x_forwarded_for:
            # The first IP is the original client
            client_ip = x_forwarded_for.split(",")[0].strip()
            
        current_time = time.time()
        
        if client_ip not in self.ip_data:
            self.ip_data[client_ip] = []
            
        # Filter timestamps within the last 60 seconds
        self.ip_data[client_ip] = [t for t in self.ip_data[client_ip] if current_time - t < 60]
        
        if len(self.ip_data[client_ip]) >= self.requests_per_minute:
            return JSONResponse(status_code=429, content={"detail": "Too Many Requests. Rate limit exceeded."})
            
        self.ip_data[client_ip].append(current_time)
        
        response = await call_next(request)
        return response
