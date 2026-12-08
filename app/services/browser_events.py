"""浏览器占用快照的线程安全事件总线（ID138）。

生产者：``BrowserSessionManager`` 在打开 / 关闭 / 弃养 / 领养 / 暂停 / 恢复等
状态变更后调用 ``publish_browser_occupied(snapshot)``（可能来自工具线程、探针线程、
API 线程）。消费者：

* 会话列表页 / 聊天页顶栏：``GET /api/browser/occupied/stream``（SSE）；
* 聊天页按钮：``app/api/chat_ws.py`` 订阅后塞进现有 writer 队列。

事件携带**完整快照**（会话数很少），前端不做增量合并，避免状态错位。
没有订阅者 / 没有事件循环时发布是零开销的空操作（离线测试也安全）。
"""

from __future__ import annotations

import asyncio
import logging
import threading

logger = logging.getLogger(__name__)

# 单订阅者队列上限：浏览器状态变化不频繁，且每次都是完整快照；
# 堆积超过这个数说明消费者卡住了，丢旧保新即可（下一次快照会自愈）。
_MAX_QUEUE = 8


class BrowserEventBus:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._queues: set[asyncio.Queue] = set()

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        with self._lock:
            self._loop = loop

    def subscribe(self) -> asyncio.Queue:
        """订阅；必须在事件循环线程内调用（会绑定当前 loop）。"""
        try:
            self.bind_loop(asyncio.get_running_loop())
        except RuntimeError:
            pass
        q: asyncio.Queue = asyncio.Queue(maxsize=_MAX_QUEUE)
        with self._lock:
            self._queues.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        with self._lock:
            self._queues.discard(q)

    def publish(self, snapshot: dict) -> None:
        """任意线程调用；只做一次 ``call_soon_threadsafe``，不阻塞、不持锁等待。"""
        with self._lock:
            loop = self._loop
            has_subscriber = bool(self._queues)
        if loop is None or not has_subscriber:
            return
        event = {"type": "browser_occupied"}
        event.update(snapshot or {})
        try:
            loop.call_soon_threadsafe(self._fanout, event)
        except RuntimeError:
            # loop 已关闭（程序退出中）：没有消费者，直接丢弃。
            pass

    def _fanout(self, event: dict) -> None:
        with self._lock:
            queues = list(self._queues)
        for q in queues:
            try:
                q.put_nowait(event)
            except asyncio.QueueFull:
                continue


bus = BrowserEventBus()


def publish_browser_occupied(snapshot: dict) -> None:
    """给 ``BrowserSessionManager`` 用的薄封装（避免调用方直接摸 bus 单例）。"""
    bus.publish(snapshot)
