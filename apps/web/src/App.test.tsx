import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "./App";

describe("App", () => {
  it("makes the unfinished security state explicit", () => {
    render(<App />);

    expect(
      screen.getByRole("heading", { name: /authentication is not implemented/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/do not use this application to protect/i)).toBeInTheDocument();
  });
});
