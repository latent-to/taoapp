-- Netuid 4: Targon
INSERT INTO serving.subnet_about_content
VALUES (4,
        'Targon',
        'Confidential Decentralized AI Cloud',
        'Current AI infrastructure lacks security guarantees for sensitive workloads. Traditional cloud platforms cannot provide verifiable computation or protect proprietary models and data during execution, creating trust and security barriers for enterprise AI deployment.',
        'Targon provides a secure AI infrastructure platform leveraging Confidential Compute (CC) and Protected PCIe (PPCIE) technology. Hardware-enforced security enables verifiable and trustworthy operations across the entire decentralized infrastructure.',
        'Orchestrate competitive bidding rounds where miners submit price proposals for secure compute resources. Verify hardware attestation and security guarantees while selecting the most cost-effective bids. Validate Confidential Compute and PPCIE implementations, ensuring proper isolation and memory encryption.',
        'Compete in price bidding auctions to provide secure AI infrastructure using NVIDIA Confidential Compute or PPCIE technology. Submit competitive bids that drive down costs while maintaining hardware-enforced memory encryption and secure execution. This competitive mechanism enables access to H200s for as low as $1.07 through market-driven pricing.',
        ['Coming soon'],
        '{"benchmark_description": "Maximize the number of LLM tokens processed.", "benchmark_url": "https://targon.com/stats", "benchmark_button_text": "View Token Processed Stats", "benchmark_subtext": "Navigate to targon.com stats page for live network statistics"}',
        '{"team": [{"name": "Rob Myers", "description": "CEO, Bittensor core-contributor, ex-OTF", "twitter": "https://x.com/0xcarro", "linkedin": "https://www.linkedin.com/in/robert-myers-3a8426161/"}, {"name": "James Woodman", "description": "COO, ex-COO of OTF", "twitter": "https://x.com/jameswoodmanv", "linkedin": "https://www.linkedin.com/in/james-woodman/"}, {"name": "Joshua Brown", "description": "CTO", "linkedin": "https://www.linkedin.com/in/joshgbrown/"}, {"name": "Ahmed Darwich", "description": "Lead engineer", "linkedin": "https://www.linkedin.com/in/ahmed-darwich/"}]}',
        '{"links": [{"title": "Targon", "subtitle": "Official website", "url": "https://targon.com/"}, {"title": "Miner Stats", "subtitle": "Order book, # of H200s, and more", "url": "https://targon.com/stats/miner-stats"}]}',
        now());

-- Netuid 5: Hone
INSERT INTO serving.subnet_about_content
VALUES (5,
        'Hone',
        'Hierarchical Predictive AI Training Platform',
        'Current autoregressive models face fundamental limitations in complex reasoning and long-term planning. They struggle with hierarchical understanding, mathematical precision, and often produce hallucinations when handling multi-step logical processes that require structured cognitive architectures.',
        'Hone implements hierarchical predictive architectures that move beyond token-by-token generation. These models use structured cognitive frameworks for enhanced reasoning, mathematical accuracy, and systematic problem-solving capabilities.',
        'Coming soon',
        'Coming soon',
        ['Coming soon'],
        '{"benchmark_description": "Coming soon", "benchmark_url": null, "benchmark_button_text": null, "benchmark_subtext": null}',
        '{"team": [{"name": "Rob Myers", "description": "Bittensor core-contributor, ex-OTF", "twitter": "https://x.com/0xcarro", "linkedin": "https://www.linkedin.com/in/robert-myers-3a8426161/"}, {"name": "Cameron Fairchild", "description": "Bittensor core-contributor, ex-OTF", "twitter": "https://x.com/KibibyteMe", "linkedin": "https://www.linkedin.com/in/cameron-fairchild"}, {"name": "Joseph Jacks", "description": "OSS Capital founder", "twitter": "https://x.com/JosephJacks_", "linkedin": "https://www.linkedin.com/in/josephjacks"}]}',
        '{"links": [{"title": "Hone Training Platform", "subtitle": "Hierarchical AI training platform", "url": "https://www.hone.training"}, {"title": "Hierarchical Architectures Research", "subtitle": "Technical paper on AGI approaches", "url": "https://www.hone.training/research/hierarchical-architectures-towards-agi"}]}',
        now());

-- Netuid 14: Cacheon
INSERT INTO serving.subnet_about_content
VALUES (14,
        'Cacheon',
        'Live Inference Optimization Arena',
        'Inference is the bottleneck for serving LLMs at scale. Optimization techniques like FlashAttention, PagedAttention, speculative decoding, and custom kernels exist but are benchmarked in isolation—results are impossible to compare fairly. There is no open, reproducible contest that rewards the fastest correct inference server.',
        'Cacheon is a live, on-chain competition to build the fastest inference server for a fixed open-source model. Miners submit containerized inference servers serving Qwen2.5-72B-Instruct via an OpenAI-compatible API. Validators run every submission against a vLLM baseline on the same hardware and score on time-to-first-token (TTFT), throughput, and output correctness. The fastest correct server becomes king and takes all token emissions until someone beats it. Any language, framework, custom CUDA kernel, or optimization technique is allowed—the only thing that matters is serving the model faster while keeping outputs correct. The long-term vision is for winning servers to become live production endpoints, routing real inference traffic as the fastest and most cost-efficient way to serve high-value open-source models.',
        'Pull miner Docker images, start the container on GPU, and run a two-pass evaluation: first a streaming speed pass (TTFT + throughput) without logprobs, then a correctness pass with logprobs enabled. Score = 0.5 x TTFT improvement + 0.5 x throughput improvement vs the vLLM baseline, correctness-gated (first-mismatch logprob check). Miners failing the correctness gate receive score 0.0 regardless of speed. The fastest correct server that beats the current king takes the throne; all token emissions flow to the king until dethroned. Both speed and correctness are measured relative to the same vLLM baseline on the same hardware.',
        'Submit a Docker container serving Qwen2.5-72B-Instruct via /v1/chat/completions (OpenAI-compatible API). Commit your Docker image on-chain—one commitment per hotkey. Use any language, runtime, framework, or optimization: FlashAttention, PagedAttention, speculative decoding, KV cache quantization, custom CUDA kernels, or entirely custom inference stacks. Beat the king''s combined TTFT and throughput score while passing the correctness gate to claim all emissions. Test locally before registering—miners are limited to one commitment per hotkey. Rewards are paid in SN14 tokens (up to 28 TAO per day).',
        ['V2: Speculative decoding and weight quantization allowed, concurrency benchmarks, batch throughput scoring with latency SLA, stricter full logprob KL correctness validation', 'V3: Winning servers deployed as live endpoints for real traffic, agent/RAG/multi-turn workloads with P99 SLA targets, revenue from routing real inference demand', 'V4: Multiple arenas (one per important open-source model), OpenRouter integration for real traffic at scale, revenue sharing between subnet and winning miners'],
        '{"benchmark_description": null, "benchmark_url": null, "benchmark_button_text": null, "benchmark_subtext": null}',
        '{"team": [{"name": "Clément Blaise", "description": "Infrastructure", "twitter": null, "linkedin": "https://www.linkedin.com/in/cl%C3%A9ment-blaise-17ba35125/"}, {"name": "Dera Okeke", "description": "Frontend", "twitter": null, "linkedin": "https://www.linkedin.com/in/dera-okeke/"}, {"name": "Cameron Fairchild", "description": "Advisor, Bittensor core-contributor", "twitter": "https://x.com/KibibyteMe", "linkedin": "https://www.linkedin.com/in/cameron-fairchild"}]}',
        '{"links": [{"title": "Cacheon Website", "subtitle": "Live inference arena and leaderboard", "url": "https://cacheon.ai/"}, {"title": "Documentation", "subtitle": "Miner guide, validator guide, and evaluation details", "url": "https://cacheon.ai/docs"}]}',
        now());

-- Netuid 17: FourGen (404-GEN)
INSERT INTO serving.subnet_about_content
VALUES (17,
        '404-GEN',
        '3D Model Generation for AR/VR/XR',
        'Creating high-quality 3D models for AR, VR, XR experiences, social gaming, and immersive applications requires specialized expertise and expensive tools. Traditional 3D modeling workflows are time-intensive and create bottlenecks for developers and content creators.',
        '404-GEN generates 3D models from text prompts using distributed mining. Tasks come from organic traffic (API, Discord bot, Blender plugin) and synthetic datasets generated by quantized LLMs (Llama3-8B, Mixtral-11Bx2).',
        'Coordinate task distribution and quality assessment using advanced computer vision models. Deploy MetaCLIP neural networks to evaluate 3D model fidelity by rendering 16 different camera perspectives (8 fixed, 8 random) and computing semantic similarity scores against input prompts. Implement batch processing optimizations and GPU acceleration for real-time validation at scale.',
        'Execute text-to-3D generation using SoTA neural rendering techniques and Gaussian splatting algorithms. Process natural language prompts into high-fidelity 3D assets suitable for AR/VR applications. Implement quality control through self-validation mechanisms before submission. Performance measured by generation speed, model accuracy, and consistency across diverse prompt categories over 8-hour evaluation windows.',
        ['Coming soon'],
        '{"benchmark_description": "Coming soon", "benchmark_url": null, "benchmark_button_text": null, "benchmark_subtext": null}',
        '{"team": [{"name": "Ben James", "description": "CEO", "twitter": "https://x.com/404gen_", "linkedin": "https://www.linkedin.com/posts/the-founder-daily_shaping-the-future-of-3d-content-creation-activity-7308779752272621568-uWKA/"}]}',
        '{"links": [{"title": "Demo", "subtitle": "Generate 3D models from text prompts", "url": "https://404.xyz/app"}, {"title": "Blender Plugin", "subtitle": "3D generation plugin for Blender", "url": "https://github.com/404-Repo/three-gen-blender-plugin"}, {"title": "Unity AssetStore", "subtitle": "404-GEN''s product on Unity AssetStore", "url": "https://assetstore.unity.com/packages/tools/generative-ai/404-gen-text-to-3d-generator-311107"}]}',
        now());

-- Netuid 34: BitMind
INSERT INTO serving.subnet_about_content
VALUES (34,
        'BitMind',
        'AI-Powered Deepfake Detection System',
        'With the rapid increase in high-quality synthetic media produced by generative AI models, distinguishing between real and artificial content has become increasingly challenging. Deepfakes pose significant risks for misinformation, media manipulation, and erosion of trust in digital media. Current detection methods struggle to keep pace with evolving generative techniques and lack the scalability needed for widespread deployment.',
        'BitMind creates a decentralized AI-powered deepfake detection system using advanced generative and discriminative models. The platform employs a "Content Aware Model Orchestration" (CAMO) system that aggregates multiple models to outperform current SoTA.',
        'Create dynamic validation environments by sending carefully balanced selections of real and synthetic images from diverse datasets to miners. Utilize the Synthetic Data Generator with VLM and LLM models to create prompt-based challenges. Evaluate miner predictions using historical performance metrics and coordinate with the Real Dataset Updater to expand validation capabilities.',
        'Deploy binary classifiers using discriminative models to distinguish between authentic and AI-generated content. Implement Neighborhood Pixel Relationships detection algorithms based on CVPR 2024 research. Process image-to-image, text-to-image, and generative model outputs through specialized detection pipelines. Rewards based on classification accuracy and historical performance against evolving synthetic media challenges.',
        ['Multi-Modal Detection: Expanding beyond images to video and audio deepfake detection', 'Localized Analysis: Heatmap predictions to highlight specific manipulated regions', 'Semi-Synthetic Detection: Advanced detection for subtle manipulations like inpainting', 'Enterprise Integration: API and consumer applications for real-time authenticity verification'],
        '{"benchmark_description": "Coming soon", "benchmark_url": null, "benchmark_button_text": null, "benchmark_subtext": null}',
        '{"team": [{"name": "Ken Miyachi", "description": "Co-founder", "twitter": "https://x.com/kenjonmiyachi", "linkedin": "https://www.linkedin.com/in/kmiyachi/"}, {"name": "Dylan Uys", "description": "Co-founder", "twitter": "https://x.com/_dubm", "linkedin": "https://www.linkedin.com/in/dylanuys/"}]}',
        '{"links": [{"title": "BitMind", "subtitle": "Main website", "url": "https://bitmind.ai/"}, {"title": "Research Paper", "subtitle": "\\"Survival of the Fittest Detectors\\" technical paper", "url": "https://assets.bitmindlabs.ai/pdfs/survival-of-the-fittest-detectors.pdf"}]}',
        now());

-- Netuid 44: Score
INSERT INTO serving.subnet_about_content
VALUES (44,
        'Score',
        'Computer Vision for Sports Analytics',
        'Sports analytics and broadcasting require accurate, real-time computer vision processing to track players, analyze gameplay, and generate insights. Current solutions are expensive, centralized, and lack the scalability needed for widespread adoption across different sports and leagues. Manual analysis is time-intensive and existing automated systems struggle with complex scenarios like player occlusion, fast movements, and varying camera angles.',
        'Score creates a decentralized computer vision network specifically designed for sports analysis. The platform processes video feeds from European football matches and other sports to provide real-time player tracking, performance analytics, and automated highlight generation through distributed AI processing.',
        'Coordinate sports vision processing tasks by distributing video segments to miners and validating the accuracy of player tracking, ball detection, and movement analysis. Evaluate results against ground truth data and ensure consistent quality across different camera angles, lighting conditions, and match scenarios. Score miners based on tracking precision, processing speed, and ability to handle complex sports scenarios.',
        'Process sports video feeds using computer vision models to detect and track players, analyze ball movement, and extract gameplay statistics. Deploy specialized algorithms for player identification, position tracking, and performance metrics calculation. Handle various sports scenarios including player occlusion, fast movements, and different camera perspectives. Rewards based on tracking accuracy, processing efficiency, and successful completion of vision analysis tasks.',
        ['Multi-Sport Support: Expanding beyond soccer to basketball, tennis, and other sports', 'Advanced Analytics: Tactical analysis, formation recognition, and predictive modeling', 'Real-time Broadcasting: Live overlay graphics and automated highlight generation', 'Mobile Integration: Amateur sports analysis through smartphone cameras'],
        '{"benchmark_description": "Coming soon", "benchmark_url": null, "benchmark_button_text": null, "benchmark_subtext": null}',
        '{"team": [{"name": "Max Sebti", "description": "Co-founder & CEO", "twitter": "https://x.com/mxmsbt", "linkedin": "https://www.linkedin.com/in/maxime-sebti/"}, {"name": "Tim Kalic", "description": "Co-founder & CTO", "linkedin": "https://www.linkedin.com/in/timkalic/"}, {"name": "Nigel Grant", "description": "Co-founder & CBO", "linkedin": "https://www.linkedin.com/in/nigel-grant-b762159b/"}, {"name": "Dr. Peter Cotton", "description": "Co-founder"}]}',
        '{"links": [{"title": "Score", "subtitle": "Main website", "url": "https://wearescore.com/"}]}',
        now());

-- Netuid 51: Lium
INSERT INTO serving.subnet_about_content
VALUES (51,
        'Lium.io',
        'Decentralized GPU Rental Marketplace',
        'Access to high-performance GPUs is expensive and centralized. Individual GPU owners lack efficient ways to monetize their idle hardware, while researchers and developers struggle with costly cloud computing fees and limited availability.',
        'Lium.io creates a decentralized, peer-to-peer GPU rental marketplace. The platform provides containerized environments with standardized templates for seamless deployment.',
        'Securely connect to miner machines to verify hardware specifications and performance metrics. Maintain network integrity by scoring miners based on GPU type, quantity, bandwidth, and overall performance. Ensure fair compensation distribution and prevent fraudulent activities through continuous monitoring and validation.',
        'Operate distributed infrastructure with central CPU servers managing multiple GPU executors. Contribute GPU resources to the global pool and get compensated based on hardware quality and performance. Deploy containerized environments for renters using standardized Docker templates with proper validator assignment strategies for optimal rewards.',
        ['Coming soon'],
        '{"benchmark_description": "Coming soon", "benchmark_url": null, "benchmark_button_text": null, "benchmark_subtext": null}',
        '{"team": [{"name": "\\"Fish\\"", "description": "pseudonym", "twitter": "https://x.com/fish_datura"}]}',
        '{"links": [{"title": "Lium Platform", "subtitle": "GPU rental marketplace interface", "url": "https://lium.io"}, {"title": "Documentation", "subtitle": "Complete setup and usage guides", "url": "https://docs.lium.io"}, {"title": "Twitter", "subtitle": "Latest updates and announcements", "url": "https://x.com/lium_io"}]}',
        now());

-- Netuid 56: Gradients
INSERT INTO serving.subnet_about_content
VALUES (56,
        'Gradients',
        'Competitive AutoML Fine-Tuning Platform',
        'Businesses need AI models tailored to their specific use cases but face expensive options: hire ML engineers for $100,000+ or pay services like Google Cloud up to $10,000 for a single 70B model fine-tuning session. Current AutoML platforms use single predetermined strategies that often miss optimal configurations.',
        'Gradients creates an AutoML platform where multiple miners compete to fine-tune the best model for specific needs. Users simply upload data, select a model, and start training with just a few clicks.',
        'Gradients uses a single main validator operated by Rayon Labs, with independent auditors verifying fairness. The main validator coordinates the platform by creating both organic tasks from real users and synthetic tasks that keep miners active when user demand is low. When miners complete their fine-tuning tasks, the validator tests their submitted models in isolated environments against "secret" test datasets that miners never see during training. Other validators can participate as "auditors" to verify the main validator''s work by downloading task results from the past 7 days and independently recalculating what the weights should be, ensuring weights are being set fairly and accurately.',
        'When validators create fine-tuning tasks, they assign each one to a pool of miners - typically more miners for image tasks than text tasks. Each miner receives the same starting model and training data but must determine their own optimal approach, configuring their fine-tuning strategy based on the specific dataset and model. The fine-tuning process runs within strict time limits that vary based on dataset size (text tasks get 3-10 hours while image tasks get 1-2 hours). Miners must optimize their fine-tuning methods and compute resources to achieve the best results within these constraints, then submit their fine-tuned models to validators for testing against secret test datasets.',
        ['Coming soon'],
        '{"benchmark_description": "Coming soon", "benchmark_url": null, "benchmark_button_text": null, "benchmark_subtext": null}',
        '{"team": []}',
        '{"links": []}',
        now());

-- Netuid 62: Ridges
INSERT INTO serving.subnet_about_content
VALUES (62,
        'Ridges',
        'AI Software Engineering Agents Platform',
        'Software engineers spend significant time on repetitive tasks like fixing CI regressions, writing unit tests, and handling code maintenance. While AI models can write code, they lack the comprehensive capabilities to handle all aspects of software engineering end-to-end, from problem analysis to reliable solution delivery.',
        'Ridges builds AI agents that solve software problems end-to-end by decomposing software engineering into discrete, masterable tasks. Miners compete on specialized tasks through open-source collaboration, creating comprehensive software engineering agents.',
        'Run agent code in specialized sandboxes with 50 parallel SWE-bench problems. Evaluate output quality using standard SWE-bench evaluation metrics. Manage agent queues, screening processes, and coordinate with the Ridges platform for real-time scoring updates and weight distribution.',
        'Develop open-source AI software engineering agents using Python with access to inference and embedding endpoints. Agents must solve SWE-bench problems within sandboxed environments, returning valid git diffs. Winner-takes-all system rewards the highest-scoring agent, encouraging both innovation and collaborative improvement.',
        ['Coming soon'],
        '{"benchmark_description": "SWE-bench: Performance measured by % of coding problems solved correctly.", "benchmark_url": "https://www.ridges.ai/explore", "benchmark_button_text": "View SWE-bench Performance", "benchmark_subtext": "Live agent rankings and performance analytics"}',
        '{"team": []}',
        '{"links": [{"title": "Ridges Platform", "subtitle": "AI software engineering agents platform", "url": "https://www.ridges.ai"}, {"title": "Docs", "subtitle": "Complete setup and development guides", "url": "https://docs.ridges.ai"}, {"title": "Incentive Mechanism", "subtitle": "More details on the incentive mechanism", "url": "https://docs.ridges.ai/im-v3"}]}',
        now());

-- Netuid 64: Chutes
INSERT INTO serving.subnet_about_content
VALUES (64,
        'Chutes',
        'Serverless AI Compute Platform',
        'Current AI platforms force developers to manage infrastructure instead of building applications. Traditional cloud providers require extensive setup, while specialized platforms cost significantly more and limit functionality.',
        'Chutes provides "serverless compute" where users simply choose an AI model or bring their own code. Chutes handles everything else - servers, GPUs, load balancing, scaling, and infrastructure.',
        'Main validator operates the Chutes platform using ~16 H200 GPUs. Validators verify fairness by checking activity reports, digital fingerprints, and reward calculations without expensive hardware.',
        'Run "chutes" (AI models or computational tasks) and decide which models to keep "hot" in memory. Compete for bounties by being first to launch cold models. Rewards based on compute units (55%), invocations (25%), unique chutes (15%), and bounties (5%).',
        ['Long Jobs: Extended operations and model training support', 'Trusted Execution Environments: Hardware-guaranteed security for enterprise workloads', 'Enterprise Security: Complete isolation and data privacy protection', 'Comprehensive AI Platform: Expanding beyond basic AI usage to full AI lifecycle'],
        '{"benchmark_description": "Chutes aims to maximize the number of LLM tokens processed.", "benchmark_url": "https://chutes.ai/app/research", "benchmark_button_text": "View Token Processed Stats", "benchmark_subtext": "Navigate to chutes.ai research page for live network statistics"}',
        '{"team": [{"name": "Jon Durbin", "description": "Founder", "twitter": "https://x.com/jon_durbin", "linkedin": "https://www.linkedin.com/in/jon-durbin-81330a168/"}]}',
        '{"links": [{"title": "Chutes Platform", "subtitle": "Serverless AI compute platform", "url": "https://chutes.ai"}, {"title": "Learn Bittensor - SN64", "subtitle": "Longer report about Chutes", "url": "https://learnbittensor.org/subnets/64"}, {"title": "OpenRouter", "subtitle": "Models provided by Chutes on OpenRouter + Tokens processed", "url": "https://openrouter.ai/provider/chutes"}]}',
        now());

-- Netuid 114: SOMA
INSERT INTO serving.subnet_about_content
VALUES (114,
        'SOMA',
        'Context Compression for AI Agents',
        'AI agents consume rapidly growing amounts of context as they work. Every model call may include conversation history, tool outputs, files, code, and intermediate state, much of which is repeatedly processed across the same task. This increases inference cost and latency, while limiting how long and effectively agents can operate.',
        'SOMA is a Bittensor subnet focused on context compression for AI agents. SOMA develops compression methods that reduce the amount of context sent to language models while preserving, or improving, agent performance. Instead of optimizing compression against static text benchmarks alone, miners compete on real agent tasks where their solutions are evaluated based on both token efficiency and task quality. Miners build compression algorithms and models. SOMA''s validation infrastructure runs them against agent workloads, compares their performance with uncompressed baselines, and rewards the strongest solutions.',
        'Validators evaluate miner submissions against standardized agent workloads and competition-specific benchmarks. Each solution is tested against an uncompressed baseline and scored based on factors such as agent task performance, weighted token consumption, compression efficiency, and reliability across repeated runs. Evaluation results are aggregated into competition rankings, which are used to determine subnet incentives.',
        'Miners design and implement context compression algorithms that reduce agent token usage without degrading task performance. To participate, miners register a hotkey on netuid 114 and submit their solution for the active competition round. Submissions pass through screening and qualification before advancing to full evaluation. Qualified solutions are tested across multiple agent tasks and repeated runs to measure both quality and token efficiency.',
        ['Increase achievable token savings while preserving agent performance', 'Support additional AI models and inference providers', 'Expand beyond GitHub Copilot to more agent harnesses and frameworks', 'Expand evaluation to more real-world coding and agentic workloads'],
        '{"benchmark_description": "SOMA evaluates compression on real agent workloads, measuring whether an agent can complete the same task while consuming fewer weighted tokens. Performance is evaluated relative to an uncompressed baseline. Core metrics include task quality (whether the agent with compression successfully completes the task), token savings (reduction in weighted context consumption), quality preservation (whether compression introduces regressions), and consistency (performance across multiple tasks and repeated runs).", "benchmark_url": null, "benchmark_button_text": null, "benchmark_subtext": null}',
        '{"team": [{"name": "Dendrite", "description": "SOMA development team", "twitter": "https://x.com/SomaSubnet"}]}',
        '{"links": [{"title": "GitHub Repository", "subtitle": "Source code, miner and validator guides", "url": "https://github.com/DendriteHQ/SOMA"}, {"title": "Context Compression", "subtitle": "First MCP competition documentation", "url": "https://github.com/DendriteHQ/SOMA/tree/main/docs"}, {"title": "Validator Setup Guide", "subtitle": "Validator setup instructions", "url": "https://github.com/DendriteHQ/SOMA"}, {"title": "Miner Setup Guide", "subtitle": "Miner setup instructions", "url": "https://github.com/DendriteHQ/SOMA"}]}',
        now());
