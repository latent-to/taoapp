#!/usr/bin/env python3
"""
Live TUI viewer for batch monitor state using memory-mapped files.
Usage: python monitor_viewer.py [state_file]
"""

import sys
import json
import time
import mmap
import struct
from pathlib import Path
from datetime import datetime, timedelta
from rich.live import Live
from rich.table import Table
from rich.progress import Progress, BarColumn, TextColumn
from rich.panel import Panel
from rich.console import Console
from rich.layout import Layout
from rich.text import Text


def load_state(state_file: Path):
    """Load state from memory-mapped file"""
    try:
        if not state_file.exists():
            return None

        with open(state_file, "r+b") as f:
            with mmap.mmap(f.fileno(), 0) as m:
                # Read length header
                m.seek(0)
                data_length_bytes = m.read(4)
                if len(data_length_bytes) < 4:
                    return None

                data_length = struct.unpack("I", data_length_bytes)[0]
                if data_length == 0 or data_length > m.size():
                    return None

                # Read JSON data
                json_data = m.read(data_length)
                return json.loads(json_data.decode("utf-8"))

    except (json.JSONDecodeError, FileNotFoundError, ValueError, struct.error):
        return None


def format_time(seconds):
    """Format seconds into human readable time"""
    if seconds == 0:
        return "Calculating..."
    return str(timedelta(seconds=int(seconds)))


def calculate_elapsed(start_time_iso):
    """Calculate elapsed time since start"""
    try:
        start = datetime.fromisoformat(start_time_iso)
        elapsed = datetime.now() - start
        return int(elapsed.total_seconds())
    except:
        return 0


def generate_display(state):
    """Generate the Rich display"""
    if state is None:
        return Panel(
            "[bold red]No state file found or unable to read state.[/bold red]\n"
            "Make sure your batch monitor is running.",
            title="Batch Monitor",
            border_style="red",
        )

    layout = Layout()
    layout.split_column(
        Layout(name="header", size=3),
        Layout(name="progress", size=3),
        Layout(name="stats", size=12),
        Layout(name="footer", size=3),
    )

    # Header
    status_color = "green" if state["status"] == "running" else "blue"
    header = Panel(
        f"[bold {status_color}]Status: {state['status'].upper()}[/bold {status_color}]",
        border_style=status_color,
    )
    layout["header"].update(header)

    # Progress bar
    progress = Progress(
        TextColumn("[bold blue]{task.description}"),
        BarColumn(bar_width=None),
        TextColumn("[progress.percentage]{task.percentage:>3.1f}%"),
        expand=True,
    )
    task = progress.add_task(
        "Progress", total=state["total_blocks"], completed=state["blocks_processed"]
    )
    layout["progress"].update(progress)

    # Stats table
    stats_table = Table(show_header=False, box=None, padding=(0, 2), expand=True)
    stats_table.add_column(style="bold cyan", justify="right", width=25)
    stats_table.add_column(style="white")

    elapsed = calculate_elapsed(state["script_start_time"])
    last_update = datetime.fromisoformat(state["last_update_time"])
    seconds_since_update = (datetime.now() - last_update).total_seconds()

    # Calculate average speed based on actual progress over time
    blocks_completed = state["current_block"] - state["start_block"]
    average_bps = blocks_completed / elapsed if elapsed > 0 else 0

    # Calculate estimated time remaining based on average speed
    blocks_remaining = state["end_block"] - state["current_block"]
    estimated_seconds_remaining = (
        blocks_remaining / average_bps if average_bps > 0 else 0
    )

    stats_table.add_row(
        "Block Range:", f"{state['start_block']:,} → {state['end_block']:,}"
    )
    stats_table.add_row("Current Block:", f"{state['current_block']:,}")
    stats_table.add_row(
        "Blocks Processed:",
        f"{state['blocks_processed']:,} / {state['total_blocks']:,}",
    )
    stats_table.add_row("", "")
    stats_table.add_row("Batches Completed:", f"{state['total_batches']:,}")
    stats_table.add_row("Current Speed:", f"{state['current_bps']:.2f} blocks/sec")

    stats_table.add_row("Average Speed:", f"{average_bps:.2f} blocks/sec")
    stats_table.add_row("", "")
    stats_table.add_row("Time Elapsed:", format_time(elapsed))
    stats_table.add_row("Time Remaining:", format_time(estimated_seconds_remaining))
    layout["stats"].update(Panel(stats_table, title="Statistics", border_style="cyan"))

    # Footer with last update
    update_color = (
        "green"
        if seconds_since_update < 10
        else "yellow"
        if seconds_since_update < 60
        else "red"
    )
    footer_text = Text()
    footer_text.append("Last updated: ", style="dim")
    footer_text.append(f"{int(seconds_since_update)}s ago", style=update_color)
    footer_text.append(" | Press Ctrl+C to exit", style="dim italic")

    layout["footer"].update(Panel(footer_text, border_style="dim"))

    return layout


def main():
    state_file = (
        Path(sys.argv[1]) if len(sys.argv) > 1 else Path("batch_monitor_state.mmap")
    )

    console = Console()
    console.clear()

    with Live(
        generate_display(None), console=console, refresh_per_second=2, screen=True
    ) as live:
        try:
            while True:
                state = load_state(state_file)
                live.update(generate_display(state))

                # Exit if complete
                if state and state.get("status") == "complete":
                    time.sleep(2)

                time.sleep(0.5)
        except KeyboardInterrupt:
            console.clear()
            console.print("[bold green]Viewer closed.[/bold green]")


if __name__ == "__main__":
    main()
