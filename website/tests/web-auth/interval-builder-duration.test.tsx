import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import IntervalBuilder from "@/builder/IntervalBuilder";

describe("IntervalBuilder duration editing", () => {
  it("keeps draft input while typing and commits plain digits as minutes", () => {
    const onChange = vi.fn();

    render(
      <IntervalBuilder
        protocol="Work: 3:00"
        onChange={onChange}
      />,
    );

    const durationInput = screen.getByPlaceholderText("3:00");
    onChange.mockClear();

    fireEvent.focus(durationInput);
    fireEvent.change(durationInput, { target: { value: "5" } });
    expect(durationInput).toHaveValue("5");
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.blur(durationInput, { target: { value: "5" } });
    expect(onChange).toHaveBeenLastCalledWith("Work: 5:00");
  });

  it("shows imported run aliases and compact stride repeats as a repeat block", () => {
    render(
      <IntervalBuilder
        protocol={[
          "Warmup: 5:00 @ Z1",
          "Run: 16:00 @ Z2 controlled treadmill or outdoor",
          "Strides: 4 x 0:20 relaxed fast with 1:40 easy between",
          "Cooldown: 5:00 @ Z1",
        ].join("\n")}
        onChange={vi.fn()}
      />,
    );

    const durationValues = screen
      .getAllByPlaceholderText("3:00")
      .map((input) => (input as HTMLInputElement).value);

    expect(durationValues).toEqual(["5:00", "16:00", "0:20", "1:40", "5:00"]);
    expect(screen.getByLabelText("Repeat count")).toHaveValue(4);
    expect(screen.getByLabelText("Repeat count")).toHaveAttribute("type", "number");
    expect(screen.getByText("Skip last recovery")).toBeInTheDocument();
  });

  it("renders long run distance, duration, pace, and zone values in readable controls", () => {
    render(
      <IntervalBuilder
        protocol={[
          "Work: 10000m @ 6:30-7:15/km",
          "Recovery: 999:59 @ Z5",
        ].join("\n")}
        onChange={vi.fn()}
      />,
    );

    const distanceInput = screen.getByLabelText("Interval distance");
    expect(distanceInput).toHaveValue(10000);
    expect(distanceInput.className).toContain("h-10");
    expect(distanceInput.className).toContain("w-28");
    expect(distanceInput.className).toContain("text-sm");
    expect(distanceInput.className).toContain("tabular-nums");

    expect(screen.getByLabelText("Interval duration")).toHaveValue("999:59");
    expect(screen.getByLabelText("Target pace minimum")).toHaveValue("6:30");
    expect(screen.getByLabelText("Target pace maximum")).toHaveValue("7:15");
    expect(screen.getByLabelText("Target pace unit")).toHaveValue("/km");
    expect(screen.getByLabelText("Target zone")).toHaveValue("Z5");
  });

  it("renders long bike FTP and watt ranges in readable target controls", () => {
    render(
      <IntervalBuilder
        sport="bike"
        protocol={[
          "Work: 999:59 @ 120-135% FTP",
          "Recovery: 3:00 @ 1234-1500w",
        ].join("\n")}
        onChange={vi.fn()}
      />,
    );

    const ftpMinInput = screen.getByLabelText("Target FTP minimum");
    expect(ftpMinInput).toHaveValue("120");
    expect(ftpMinInput.className).toContain("h-10");
    expect(ftpMinInput.className).toContain("w-24");
    expect(ftpMinInput.className).toContain("text-sm");
    expect(ftpMinInput.className).toContain("tabular-nums");

    expect(screen.getByLabelText("Target FTP maximum")).toHaveValue("135");
    expect(screen.getByLabelText("Target watts minimum")).toHaveValue("1234");
    expect(screen.getByLabelText("Target watts maximum")).toHaveValue("1500");
  });

  it("renders bike graph presets and serializes FTP targets", () => {
    const onChange = vi.fn();

    render(
      <IntervalBuilder
        sport="bike"
        protocol="Work: 10:00 @ 90% FTP"
        onChange={onChange}
      />,
    );

    const graph = screen.getByTestId("bike-workout-graph");
    expect(graph).toBeInTheDocument();
    expect(graph.querySelector("svg text")).toBeNull();
    expect(screen.getByTestId("bike-workout-graph-label")).toHaveTextContent("90% FTP");
    expect(screen.getByText("Sweet Spot")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Sweet Spot"));
    expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining("Repeat 2x"));
    expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining("88-94% FTP"));
  });

  it("renders swim graph presets and serializes swim pace targets", () => {
    const onChange = vi.fn();

    render(
      <IntervalBuilder
        sport="swim"
        protocol="Work: 100yd @ Free"
        onChange={onChange}
      />,
    );

    expect(screen.getByTestId("swim-workout-graph")).toBeInTheDocument();
    expect(screen.getByText("200s Threshold")).toBeInTheDocument();

    fireEvent.click(screen.getByText("200s Threshold"));
    expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining("Repeat 3x"));
    expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining("1:40/100yd"));
  });
});
