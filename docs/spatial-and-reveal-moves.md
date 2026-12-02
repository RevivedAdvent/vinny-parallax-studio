# Spatial and reveal moves

In **Camera Movements**, expand **Spatial and reveal moves** and choose a movement. Set its start and duration, then preview it by scrubbing or playing the scene. These moves use the 2.5D virtual camera and layer depth. Basic spatial movements run at a constant speed and hold their endpoints.

| Movement | What it does | Main controls |
| --- | --- | --- |
| Truck / lateral track | Translates the camera sideways and moves near planes more than distant planes. | Target X |
| Pedestal | Translates the camera vertically with the view held level. | Target Y |
| Diagonal drift | Translates the camera in two directions along a straight path. | Target X and Y |
| Crane / boom | Follows a boom arc with a change in camera height, reach, and aim. | Target Y |
| Tracking / follow | Keeps the selected artwork layer near a screen point as it moves. | Layer, screen X and Y |
| Reveal move | Offsets selected layers to uncover the artwork behind them. | Layers, offset X and Y |

The coordinate picker maps scene targets to the middle-depth plane. Tracking uses screen coordinates, and Reveal offsets apply on top of the selected layers' arranged positions. Use **Timeline** to change timing, open the inspector, or delete a move. See the [camera quick guide](camera-quick-guide.md) for projection limits and the rest of the movement catalog.
