import asyncio
import random
import time
import json
from natural_tao_assistant import (
    NaturalTAOAssistant,
    create_openai_client,
    get_model_name,
)

FALLBACK_ACKNOWLEDGMENTS = [
    "I'll help you with that.",
    "Let me assist you with that.",
    "I'll take care of that for you.",
    "I'll handle that request for you.",
    "I'm on it!",
    "I'll get right on that.",
    "Allow me to help you with that.",
]


class LightningAcknowledgmentGenerator:
    """Generate fast acknowledgments using the configured ACKNOWLEDGMENT_MODEL"""

    def __init__(self, base_assistant: NaturalTAOAssistant):
        self.assistant = base_assistant

        from natural_tao_assistant import ACKNOWLEDGMENT_MODEL, GROQ_FALLBACK_MODEL

        self.ack_model = ACKNOWLEDGMENT_MODEL
        self.ack_client = create_openai_client(ACKNOWLEDGMENT_MODEL)

        self.fallback_model = GROQ_FALLBACK_MODEL
        self.fallback_client = create_openai_client(
            GROQ_FALLBACK_MODEL
        )  # None if no key

        self.subnet_mapping = getattr(base_assistant, "subnet_mapping", {})

    async def generate_acknowledgment(self, query: str) -> str:
        """Generate smart acknowledgment using existing TAO context"""

        # Build context using assistant's existing context
        conversation_context = "TAO.app is an advanced analytics platform, decentralized exchange, and API provider for the subnets on Bittensor."

        # Include subnet mapping context for better understanding
        subnet_context = ""
        if self.subnet_mapping:
            # Include a few example subnets for context
            example_subnets = dict(list(self.subnet_mapping.items())[:5])
            subnet_context = f"\nKnown subnets: {json.dumps(example_subnets)}"

        # Lightning-fast acknowledgment prompt (optimized for speed)
        acknowledgment_prompt = f"""You are a professional TAO/Bittensor analytics assistant. Generate a brief, natural acknowledgment showing you understand their request.

User query: "{query}"
{conversation_context}{subnet_context}

Generate a professional acknowledgment in this format: "I'll [action] for you."

Examples:
- "What's the price of SN13?" → "I'll get the current price information for Subnet 13 for you."
- "Compare subnet 1 vs 18" → "I'll compare Subnet 1 and Subnet 18 for you."
- "Which subnets have best APY?" → "I'll check which subnets have the best yields right now."
- "How is my portfolio doing?" → "I'll analyze your portfolio performance for you."

Keep under 12 words. Be specific about what you'll do.

Acknowledgment:"""

        try:
            print(f"[DEBUG] Trying {self.ack_model} for acknowledgment generation")
            response = self.ack_client.chat.completions.create(
                model=get_model_name(self.ack_model),
                messages=[{"role": "user", "content": acknowledgment_prompt}],
                temperature=0.2,
                max_tokens=100,
                timeout=3.0,
            )

            content = response.choices[0].message.content
            acknowledgment = (content or "").strip()
            if not acknowledgment:
                raise ValueError("model returned empty acknowledgment content")
            acknowledgment = acknowledgment.replace('"', "").replace("'", "")
            if not acknowledgment.endswith("."):
                acknowledgment += "."

            print(f"[DEBUG] Acknowledgment successful: {acknowledgment}")
            return acknowledgment

        except Exception as e:
            print(f"[DEBUG] Acknowledgment failed: {e}, falling back to Groq")

            if not self.fallback_client:
                return random.choice(FALLBACK_ACKNOWLEDGMENTS)

            try:
                response = self.fallback_client.chat.completions.create(
                    model=get_model_name(self.fallback_model),
                    messages=[{"role": "user", "content": acknowledgment_prompt}],
                    temperature=0.2,
                    max_tokens=100,
                    timeout=2.0,
                )

                content = response.choices[0].message.content
                acknowledgment = (content or "").strip()
                if not acknowledgment:
                    return random.choice(FALLBACK_ACKNOWLEDGMENTS)
                acknowledgment = acknowledgment.replace('"', "").replace("'", "")
                if not acknowledgment.endswith("."):
                    acknowledgment += "."

                print(f"[DEBUG] Groq fallback successful: {acknowledgment}")
                return acknowledgment

            except Exception as e2:
                print(f"[DEBUG] Groq fallback also failed: {e2}")
                return random.choice(FALLBACK_ACKNOWLEDGMENTS)


class FastTAOAssistant:
    """Fast TAO assistant with instant acknowledgments and hidden CoT"""

    def __init__(self):
        self.assistant = None
        self.acknowledgment_generator = None

    async def connect(self):
        """Connect and initialize"""
        print("⚡ Connecting to Streaming TAO Analytics...")
        self.assistant = await NaturalTAOAssistant().connect()

        # Initialize acknowledgment generator with existing assistant
        self.acknowledgment_generator = LightningAcknowledgmentGenerator(self.assistant)

        print("✅ Streaming TAO ready!")
        return self

    async def ask(self, query: str, show_progress: bool = True) -> str:
        """Ask with lightning acknowledgment and progress"""
        if not self.assistant:
            raise RuntimeError("Assistant not connected. Call connect() first.")

        acknowledgment_start = time.time()

        if show_progress:
            # Lightning-fast acknowledgment generation
            acknowledgment_task = asyncio.create_task(
                self.acknowledgment_generator.generate_acknowledgment(query)
            )

            # Start main processing in parallel
            processing_task = asyncio.create_task(self.assistant.process_query(query))

            # Get acknowledgment (should be ready in 200-400ms)
            acknowledgment = await acknowledgment_task
            acknowledgment_time = time.time() - acknowledgment_start

            print(f"\n💬 {acknowledgment}")
            print(f"⚡ [acknowledgment: {acknowledgment_time * 1000:.0f}ms]")

            # Show simple progress updates
            progress_task = asyncio.create_task(self._show_progress())

            # Wait for main processing
            result = await processing_task

            # Stop progress when processing completes
            progress_task.cancel()
            try:
                await progress_task
            except asyncio.CancelledError:
                pass
        else:
            # No progress mode
            result = await self.assistant.process_query(query)

        # Show results
        response = result.get("response", "No response generated")

        if show_progress:
            total_time = time.time() - acknowledgment_start
            tools_used = len(result.get("tools_used", []))
            model = result.get("model_used", "unknown")
            complexity = result.get("complexity", "unknown")

            print(
                f"\n📊 [{model}, {tools_used} tools, {complexity}, {total_time:.1f}s total]"
            )

        return response

    async def process_query(
        self, query: str, memory=None, client_context: str | None = None
    ) -> dict:
        """Process query with hidden CoT - compatible with server.py

        Args:
            query: The user's query string
            memory: SessionMemoryManager instance for this request
            client_context: Which surface is asking (shapes response wording only)
        """
        if not self.assistant:
            raise RuntimeError("Assistant not connected. Call connect() first.")

        result = await self.assistant.process_query(
            query, memory=memory, client_context=client_context
        )
        return result

    async def process_query_with_streaming(
        self,
        query: str,
        stream_callback=None,
        memory=None,
        client_context: str | None = None,
    ):
        """Process query with streaming progress updates

        Args:
            query: The user's query string
            stream_callback: Async callback for streaming updates
            memory: SessionMemoryManager instance for this request (avoids global state)
            client_context: Which surface is asking (shapes response wording only)
        """
        if not self.assistant:
            raise RuntimeError("Assistant not connected. Call connect() first.")

        # Send instant acknowledgment
        if stream_callback:
            acknowledgment = (
                await self.acknowledgment_generator.generate_acknowledgment(query)
            )
            await stream_callback("acknowledgment", acknowledgment)

        # Start progress updates in background
        progress_task = asyncio.create_task(self._show_progress(stream_callback))

        # Process the actual query - pass memory through
        result = await self.assistant.process_query(
            query, memory=memory, client_context=client_context
        )

        # Cancel progress updates
        progress_task.cancel()
        try:
            await progress_task
        except asyncio.CancelledError:
            pass

        # Send completion
        if stream_callback:
            await stream_callback("complete", "Analysis complete!")

        return result

    async def _show_progress(self, stream_callback=None):
        """Show simple progress updates"""
        try:
            progress_messages = [
                "Understanding your request",
                "Gathering the latest data",
                "Processing information",
                "Preparing your response",
            ]

            base_delay = 0.8  # Natural pacing

            for i, message in enumerate(progress_messages):
                await asyncio.sleep(base_delay)

                if stream_callback:
                    # Stream to frontend
                    await stream_callback("progress", message)
                else:
                    # Console output (existing behavior)
                    print(f"🔄 {message}")

        except asyncio.CancelledError:
            pass

    async def close(self):
        """Close connection"""
        if self.assistant:
            await self.assistant.close()
            print("👋 Lightning TAO disconnected")


async def main():
    """Simple main loop - exactly like natural_tao_assistant.py"""
    assistant = None

    try:
        print("⚡ Lightning TAO Analytics Assistant")
        print("=" * 50)

        assistant = await FastTAOAssistant().connect()

        print("\n⚡ Features:")
        print("• Lightning-fast acknowledgments (200-400ms)")
        print("• Reuses your existing TAO context and subnet mapping")
        print("• Simple progress tracking")
        print("• Full integration with your 4-step pipeline")

        print("\nExamples:")
        print("• What's the price of SN13?")
        print("• Compare sn13 and sn42")
        print("• Which subnets have the best APY?")
        print("• How is subnet 18 performing?")
        print("\nType 'exit' to quit.\n")

        while True:
            try:
                query = input("💬 Ask me: ").strip()

                if query.lower() in ["exit", "quit", "q"]:
                    break

                if not query:
                    continue

                response = await assistant.ask(query)
                print(f"\n{response}\n")

            except KeyboardInterrupt:
                break
            except Exception as e:
                print(f"\n❌ Error: {e}\n")

    except Exception as e:
        print(f"Failed to start: {e}")
    finally:
        if assistant:
            await assistant.close()
        print("\nGoodbye! 👋")


if __name__ == "__main__":
    asyncio.run(main())
