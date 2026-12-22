"""The recognizer: convolutions over the pen trajectory, a bidirectional LSTM, and one
output per character of synth.CHARSET plus the CTC blank (index 0)."""

from __future__ import annotations

import torch
from torch import nn

from synth import CHARSET

N_FEAT = 4
N_OUT = len(CHARSET) + 1


class HTR(nn.Module):
    def __init__(self, width: int = 192, layers: int = 3) -> None:
        super().__init__()
        self.conv = nn.Sequential(
            nn.Conv1d(N_FEAT, 96, 5, padding=2),
            nn.GELU(),
            nn.Conv1d(96, 128, 5, stride=2, padding=2),
            nn.GELU(),
            nn.Conv1d(128, 160, 5, stride=2, padding=2),
            nn.GELU(),
        )
        self.lstm = nn.LSTM(160, width, num_layers=layers, bidirectional=True, batch_first=True, dropout=0.15)
        self.head = nn.Linear(2 * width, N_OUT)

    @staticmethod
    def out_len(n: torch.Tensor) -> torch.Tensor:
        return ((n - 1) // 2) // 2 + 1

    def forward(self, x: torch.Tensor, lengths: torch.Tensor | None = None) -> torch.Tensor:
        """x: (B, T, 4) → log-probabilities (B, T', N_OUT)."""
        h = self.conv(x.transpose(1, 2)).transpose(1, 2)
        # Padded batches run through the LSTM as they are: packing is many times slower on
        # Apple GPUs, and the training batches hold lines of near equal length.
        h, _ = self.lstm(h)
        return self.head(h).log_softmax(-1)


def export(model: HTR, path: str) -> None:
    model = model.eval().cpu()
    x = torch.zeros(1, 200, N_FEAT)
    torch.onnx.export(
        model,
        (x,),
        path,
        input_names=["features"],
        output_names=["logprobs"],
        dynamic_axes={"features": {1: "t"}, "logprobs": {1: "t2"}},
        opset_version=17,
        dynamo=False,
    )


if __name__ == "__main__":
    import sys

    m = HTR()
    print(sum(p.numel() for p in m.parameters()) / 1e6, "M params")
    export(m, sys.argv[1] if len(sys.argv) > 1 else "/tmp/htr.onnx")
