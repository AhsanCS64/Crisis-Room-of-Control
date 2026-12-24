# Crisis Room of Control (CRC)

CRC is a Streamlit simulation of city dispatch and national disaster response in Bangladesh. It includes trained dispatch agents, satellite damage assessment and a synthetic person search demo. The simulation is for education and research.

## Sovereign Defense

### Live sandbox

Open **Defense** to start with an empty map. Drag a plane, missile or ground unit onto a district or sector card to start its approach. Grab the moving icon or its arrival marker to redirect it. The clock holds while you drag a placed unit, and the unit keeps its remaining countdown after you release it. Pause to set up a larger test, change the selected sector’s approach direction or erase a piece. You can also select a piece and tap a sector.

The PPO actor receives the current counts, shared resource availability, bearings and fictional exposure. The client checks coverage again at each arrival. Blue badges show matching defenses and an exclamation mark identifies an uncovered unit. In Live PPO mode, **Points exposed** counts the next arrival group. In Manual mode, the main coverage summary counts all incoming units. The score and event log record actual arrivals. Export saves the event log as JSON.

Try a manual defense by dragging a fighter onto a sector during a countdown. Placing a defender switches to manual control. The panel compares manual and Live PPO exposure for the next arrival group. Selecting **PPO** releases manual placements. Fighters and support return six simulation seconds after use. Interceptors are consumed. **Reset** clears the board and restores the initial stock.

The sandbox loads `artifacts/sovereign-ppo-live.npz`. The panel shows **Live PPO** when the checkpoint supplies the allocation. The actor chooses a response for the next arrival group using queued arrival timers, remaining cooldowns and available resources. The game requests another decision at contact. Planes and missiles have distinct game timers, and their exact map positions are visual within each sector. Use `python train_sovereign_live.py --device cuda` to reproduce the training. If the live checkpoint is absent, the sandbox uses the round-trained policy.

### Guided rounds

Select **Guided rounds** and **Present** to fill the workspace with the map and round explanation. Press **Esc** to exit. Select **Next phase** to walk through incoming units, allocation, coverage and score. The score stays on screen until you select **Next round**. **One round** plays to the next score. **Autoplay** runs all ten rounds at 15 seconds per round at 1×, plus model processing time.

### Demonstrate the first round

Choose Standard resources, Escalating impact and seed 44. Each square represents one incoming unit throughout the round. Blue plus signs show assignments, green checks show coverage, and orange exclamation marks show units that got through. The circle legend changes with each phase. Select a sector to focus on it, drag to pan, or use the zoom controls.

1. **Incoming** shows four air units and six ground units. An uncovered air unit costs 2 × impact × directional exposure. An uncovered ground unit costs 2.
2. **Allocation** shows the directional PPO policy assigning three fighters to North Reach. Each uncovered air unit there would cost 8 points. Central Basin gets one ground support unit and South Coast gets two. The policy spends no interceptors.
3. **Coverage** accounts for all ten units. Six are covered. Three ground units get through in North Reach and one air unit gets through in South Coast.
4. **Score** shows 3 × 2 + 1 × 4 = 10 disruption. The same wave would cost 40 without any response. This comparison measures the effect of a response on this wave. Use the paired policy benchmark below the log to compare trained policies across scenarios.

During **Coverage**, incoming aircraft follow the indicated bearing. A shot and burst represent each covered air unit. Ground coverage appears as a shield. Orange rings identify uncovered units. The highlighted square follows the action. **Replay effects** repeats the illustration without advancing the simulation, spending resources or changing the score. Reduced-motion mode keeps the counts and outcomes visible without the effects.

The map groups Bangladesh’s 64 districts into three fictional sectors. Arrows show incoming air direction. The model allocates aggregate resources and simulates no aircraft movement or physical collisions. Directional exposure is synthetic and changes each round. Fighters and ground support renew each round. Every assigned interceptor reduces the remaining stock, even if the assignment exceeds demand. Expand any round in the log to inspect the arithmetic. The JSON export includes the inputs and scores for every round.

Select **Edit round** to pause and revise the current wave. Select any sector on the map or in the menu, change incoming counts and approach direction, and divide available resources with the + and − controls. To place resources directly, pick **Add fighter**, **Add interceptor**, or **Add support** under **Map click** and select a district or sector label.

**Clear orders** frees all allocations. **Use PPO** recalculates all three sectors for the edited counts. **Run round** plays the edited round once. **Cancel** returns to the paused position. Direction selects a synthetic sector exposure for the current wave. The updated policy observes both direction and exposure along with counts and readiness. The district map provides visual context. The run export includes edited waves.

**Compare policies** evaluates Joint PPO, interceptor Q-learning, imitation, and priority on the same scenarios.

Train a new actor using the project's PyTorch dependency.

```shell
python train_sovereign_ppo.py
```

In a Kaggle notebook with a GPU accelerator, add `--device cuda` to the command.

The trainer samples complete scenarios across all resource tiers and impact profiles. It uses seeds 60000–69999 for rollouts and 71000–71159 to select the actor with the lowest mean validation disruption. The default export is `artifacts/sovereign-ppo-trained.npz`. To install a direction-aware checkpoint, save it as `artifacts/sovereign-ppo-directional.npz`. The app falls back to the original checkpoint when that file is absent. The exported actor works with preview, autoplay, and the live benchmark.

## Deploy

1. Create a [Hugging Face model repository](https://huggingface.co/new) such as `crc-models`. Upload the **contents** of the sibling `HuggingFace` folder to the repository root. Preserve `damage-binary-encoder/`. Copy the model repository ID and its full commit hash.
2. Push the **contents of this folder** to a GitHub repository. Include `.streamlit/config.toml`, `static/`, `artifacts/`, `data/`, `vision/`, `notebooks/` and the root files. The model binaries belong in the separate model repository.
3. In [Streamlit Community Cloud](https://share.streamlit.io/), select the GitHub repository and branch. Set the main file to `streamlit_app.py` and select Python 3.12. In [Advanced settings → Secrets](https://docs.streamlit.io/deploy/streamlit-community-cloud/deploy-your-app/secrets-management), paste these settings and replace the example values.

```toml
CRC_MODEL_REPO = "your-account/crc-models"
CRC_MODEL_REVISION = "replace-with-full-model-commit-hash"
# For a private or gated model, add a read-only token with access to this repo.
# CRC_HF_TOKEN = "your-read-token"
# Optional on hosts with enough memory for the additional CLIP backbone
# CRC_ENABLE_CLIP = "1"
```

4. Deploy and test **City dispatch → Compare**, **National response → Compare**, and **Vision lab → Load xBD example → Assess damage**. With the model files available, each comparison shows five dispatchers. The example should return **Damage detected** and an orange overlay.

CRC loads weights on the server using the [Hugging Face Hub cache](https://huggingface.co/docs/huggingface_hub/en/guides/download). Map startup loads only the dispatch actors. Vision checkpoints load on first use. Inference runs on the Streamlit CPU. Uploaded images stay in the app session and are never sent to the model repository. Keep credentials in Streamlit secrets. Use a fixed model revision for deployment. If you omit the revision, the app uses `main`. CRC checks the downloaded files against `model_files.json`. Update the checksums with any intentional model replacement.

Without a model repository or a local model folder, the maps still run with manual and heuristic dispatch. If a download fails, check the repository ID, revision, file paths and read permissions, then reload the app.

## Run locally

Use Python 3.12 in a virtual environment. From the directory containing `streamlit_app.py`, run

```shell
python -m pip install -r requirements.txt
python -m streamlit run streamlit_app.py
```

Open [the dashboard](http://localhost:8501). For local development, keep the supplied `GitHub` and `HuggingFace` folders side by side or provide the settings above in `.streamlit/secrets.toml`. Leave that file out of version control. With the weights available, run `python -m unittest -v test_playback` to check simulation playback and response metrics.

## Research notebook

[CRC xBD V3](notebooks/CRC-xBD-v3.ipynb) contains the experimental two-stage building detector and damage grader for Kaggle. It uses the xView2 dataset and two T4 GPUs. The deployed damage models use a separate DINOv2 classifier and MobileNetV3 segmentation network. Running the notebook is optional.

## Classroom demo

1. Open **Model inference** and click **Guided demo**. City dispatch starts with scenario seed 44. Compare the probabilities of holding and responding to each legal call. **Inspect values** opens the normalized observation, layer activations and logits.
2. Switch **Actor seed** between 44 and 45 while keeping the scenario seed fixed. The inputs for E-1 stay the same and the trained weights change. **Play decisions** runs an independent simulation and skips ticks without model calls. Pause to inspect a unit or reopen an earlier prediction in the decision log.
3. In National response, the raw model can hold all available units. The national map defaults to Priority. **PPO + Priority** assigns available teams after the model acts. The decision log distinguishes heuristic follow-up from the actor's own choice.
4. In **Vision lab**, click **Load xBD example** or upload aligned before-and-after satellite images of the same area. Select **Assess damage** to see the tile decision, damage score and threshold. Then test a clothing query. The retrieval networks rank by cosine similarity.
5. To see a live prediction from a map, select **MaskablePPO** or **PPO + Priority** and advance one step with eligible units. Return to **Model inference**. Predictions from **Vision lab** appear here too. **Export** saves the latest 80 predictions as JSON. Refreshing clears the session.

## Edit the scenario

Drag an active incident to another road or district. Select a marker or queue row to use **Move** or **Delete**. Moving pauses playback and recomputes assigned routes. Deletion releases assigned units, preserves past harm and leaves future scheduled events intact. Only successfully completed calls count as resolved. **Timeline → Export run** includes both edits.

### Manage the response fleet

Use **+** beside a sector and choose a map position. The new unit starts there with its home station. City units travel by road. National rescue and medical teams can also travel by air and relief teams by water. New relief teams add 10 supplies by road or 5 by water to their starting depot. You can keep adding units to any sector during an active run. Large fleets can take longer to display and dispatch.

Drag an active unit or select **Move** to reposition it. Its home stays fixed. If it was assigned, it continues toward the same call using a recalculated route. A unit with no open route is released. Use **−** to remove a specific unit. The incident stays open and the depot retains remaining supplies. A sector can be empty and still accept new units. Fleet changes affect only the current run.

The national view uses geographic district boundaries. The green land texture is illustrative. The red capital marker identifies Dhaka. Open **Layers** to toggle district labels and the simulated transport network. Zoom in for local names.

### National response metrics

The national dashboard adds the estimated exposure of all incidents so far, including resolved calls. People count as reached when every required team first arrives at their incident. The remaining population is awaiting assistance. Response coverage divides reached by affected. These are incident estimates, so the same people may be counted in more than one event. Deleting a call removes its exposure from the current counts. **Timeline** shows how many people had been reached at each hour.

**Compare** shows the share of affected people reached within 24 and 72 hours of each incident starting. **Results → Dispatch agents → National response** reports the average of those percentages across the paired scenario seeds. Each scenario has equal weight, with trained actors averaged within each scenario first.

## Deployed models

| Model | File in the model repository | Inference |
| --- | --- | --- |
| City MaskablePPO | `ppo-city-44.npz`, 45, 46 | 94 inputs, two 64-unit tanh layers, 13 actions |
| National MaskablePPO | `ppo-national-44.npz`, 45, 46 | 122 inputs, two 64-unit tanh layers, 17 actions |
| Damage assessment | `storm-classifier.pt` and `damage-binary-encoder/` | Shared DINOv2-S encoder and a spatial classifier for damage across a satellite tile |
| Compact person search | `crisisfind.pt` | CNN and garment-aware text encoder, 96-dimensional vectors |
| Fine-tuned CLIP | `clip-projections.pt` | OpenAI ViT-B/32 with trained image and text projections, 512-dimensional vectors |

The maps use the trained seed-44 actors. NumPy runs the exported actor weights directly. The dashboard also exposes actors 45 and 46. Action probabilities are a softmax over legal actions. The actor selects the largest logit. Grouped PPO dots summarize absolute activations. Vision diagrams illustrate the architecture. Bars show actual model outputs.

CPU latency covers model computation and excludes loading weights, network round trips and rendering. Hosted deployments use Compact search by default. Set `CRC_ENABLE_CLIP = "1"` to enable CLIP, which downloads the OpenAI ViT-B/32 backbone separately and caches gallery embeddings. Its first run may take several minutes and needs internet access for the pretrained backbone on a fresh host. For a low-memory or offline presentation, use Compact person search. The person gallery is synthetic. Open **Damage evaluation** from Vision lab or Results for the held-out xBD tile metrics, confusion matrix and results by disaster.

### Assess satellite imagery

1. Open **Vision lab → Damage assessment**. Click **Load xBD example** to use the Santa Rosa wildfire pair, or choose a before-event image and an after-event image of the same area.
2. For your own images, use the same pixel dimensions, scale and alignment. Each PNG, JPEG or WebP file can be up to 5 MB and each edge must be 128–1,024 pixels.
3. Select **Assess damage** to see the decision for the whole image pair. The classifier flags damage when the score reaches the validation-selected threshold of 11.5%. When the segmentation checkpoint is installed, the after image also highlights predicted damaged-building pixels in orange. Use **Damage overlay** to switch between the prediction and the original image.
4. Use **Download prediction CSV** to save the tile result or open **View evaluation** for held-out classification and segmentation metrics.

The [held-out evaluation](artifacts/storm-results.json) recorded 428 correct predictions on 545 held-out Hurricane Florence and Santa Rosa wildfire tiles (78.5% accuracy). The app runs the exported classifier and its bundled DINOv2 encoder locally on CPU. The classifier and encoder come from the model repository. The evaluation report is in `artifacts/storm-results.json`. [xBD paper](https://arxiv.org/abs/1911.09296) · [Dataset mirror](https://www.kaggle.com/datasets/tunguz/xview2-challenge-dataset-train-and-test)

The two example PNGs are the original xBD images for tile `santa-rosa-wildfire_00000196`, held out in this model's evaluation. Imagery is credited to Maxar Open Data and the xBD dataset to the xView2 Challenge (Gupta et al., 2019). [xView2 project](https://www.sei.cmu.edu/projects/xview-2-challenge/) · [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) · [PNG source](https://www.kaggle.com/datasets/tunguz/xview2-challenge-dataset-train-and-test)

## Data and licenses

City roads and building footprints come from [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under the ODbL. The source extract is `data/dhanmondi.osm`. Bangladesh district boundaries are from Bangladesh Bureau of Statistics and OCHA ROAP via [geoBoundaries ADM2](https://www.geoboundaries.org/api/current/gbOpen/BGD/ADM2/) under CC BY 3.0 IGO. The display projects coordinates and adds illustrative heights, lighting and background texture. District corridors, incidents, resources and simulated harm are educational approximations.

Lucide and font licenses are included under `static/`.
