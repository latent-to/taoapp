import json
import mmap
import struct
from time import monotonic
from collections import deque
from pathlib import Path
from datetime import datetime
from threading import Lock

from etl.python.utils.utils import logger


class BatchMonitor:
    def __init__(
        self,
        end_block: int,
        start_block: int,
        batch_size: int,
        state_file: str = "batch_monitor_state.mmap",
    ):
        self.end_block = end_block
        self.start_block = start_block
        self.total_blocks = end_block - start_block
        self.batch_size = batch_size
        self.last_start = monotonic()
        self.current_block = start_block
        self.avg_bps = deque(maxlen=1000)
        self.state_file = Path(state_file)
        self.lock = Lock()

        self.total_batches_processed = 0
        self.current_bps = 0
        self.script_start_time = datetime.now().isoformat()

        # Create memory-mapped file (5MB should be plenty for JSON state)
        self.mmap_size = 5 * 1024 * 1024  # 5MB
        self._init_mmap()
        self._write_state()

    def _init_mmap(self):
        """Initialize memory-mapped file"""
        # Create/open file
        with open(self.state_file, "wb") as f:
            f.write(b"\x00" * self.mmap_size)

        # Open for reading and writing
        self.file_handle = open(self.state_file, "r+b")
        self.mmap_handle = mmap.mmap(self.file_handle.fileno(), self.mmap_size)

    def _write_state(self):
        """Write current state to memory-mapped file"""
        with self.lock:
            progress = self.current_block - self.start_block
            avg_bps = sum(self.avg_bps) / len(self.avg_bps) if self.avg_bps else 0
            remaining_blocks = self.total_blocks - progress
            estimated_seconds = remaining_blocks / avg_bps if avg_bps > 0 else 0

            state = {
                "start_block": self.start_block,
                "end_block": self.end_block,
                "current_block": self.current_block,
                "total_blocks": self.total_blocks,
                "blocks_processed": progress,
                "progress_percent": (progress / self.total_blocks) * 100
                if self.total_blocks > 0
                else 0,
                "total_batches": self.total_batches_processed,
                "current_bps": self.current_bps,
                "average_bps": avg_bps,
                "estimated_seconds_remaining": int(estimated_seconds),
                "script_start_time": self.script_start_time,
                "last_update_time": datetime.now().isoformat(),
                "status": "running",
            }

            json_data = json.dumps(state, indent=2).encode("utf-8")
            data_length = len(json_data)

            # Write length header (4 bytes) followed by JSON data
            self.mmap_handle.seek(0)
            self.mmap_handle.write(struct.pack("I", data_length))
            self.mmap_handle.write(json_data)
            self.mmap_handle.flush()

    def begin_batch(self, batch_size: int | None = None):
        self.batch_size = batch_size or self.batch_size
        self.last_start = monotonic()
        logger.debug(
            f"Gathering blocks from {self.current_block} to {self.current_block + self.batch_size}"
        )

    def end_batch(self):
        end_time = monotonic()
        time_elapsed = end_time - self.last_start
        self.current_block += self.batch_size

        blocks_per_second = self.batch_size / time_elapsed
        self.current_bps = blocks_per_second
        self.avg_bps.append(blocks_per_second)
        self.total_batches_processed += 1

        # Write state to memory-mapped file
        self._write_state()

        progress = self.current_block - self.start_block
        average_bps = sum(list(self.avg_bps)) / len(self.avg_bps)
        remaining_blocks = self.total_blocks - progress
        estimated_seconds = remaining_blocks / average_bps if average_bps > 0 else 0

        logger.debug(
            f"{self.batch_size} blocks gathered in {time_elapsed:.2f} seconds.\n"
            f"Currently {(progress / self.total_blocks) * 100:.2f}% complete.\n"
            f"Estimated time to completion: {estimated_seconds / 3600:.2f} hours.\n"
        )

    def mark_complete(self):
        """Mark the process as complete"""
        with self.lock:
            # Read current state, update status, write back
            self.mmap_handle.seek(0)
            data_length = struct.unpack("I", self.mmap_handle.read(4))[0]
            json_data = self.mmap_handle.read(data_length)
            state = json.loads(json_data.decode("utf-8"))

            state["status"] = "complete"
            state["last_update_time"] = datetime.now().isoformat()

            json_data = json.dumps(state, indent=2).encode("utf-8")
            data_length = len(json_data)

            self.mmap_handle.seek(0)
            self.mmap_handle.write(struct.pack("I", data_length))
            self.mmap_handle.write(json_data)
            self.mmap_handle.flush()

    def close(self):
        """Clean up resources"""
        if hasattr(self, "mmap_handle"):
            self.mmap_handle.close()
        if hasattr(self, "file_handle"):
            self.file_handle.close()
