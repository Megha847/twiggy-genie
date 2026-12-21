import { NextResponse } from "next/server";
import { ZodError } from "zod";

export interface StructuredErrorBody {
  error: {
    code: string;
    message: string;
    nextStep: string;
  };
}

export class AppError extends Error {
  readonly code: string;
  readonly nextStep: string;
  readonly status: number;

  constructor(code: string, message: string, nextStep: string, status = 400) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.nextStep = nextStep;
    this.status = status;
  }

  toBody(): StructuredErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        nextStep: this.nextStep,
      },
    };
  }
}

export function errorResponse(err: unknown): NextResponse<StructuredErrorBody> {
  if (err instanceof AppError) {
    return NextResponse.json(err.toBody(), { status: err.status });
  }

  if (err instanceof ZodError) {
    const first = err.issues[0];
    const path = first?.path.length ? `${first.path.join(".")}: ` : "";
    const message = first ? `${path}${first.message}` : "Invalid request body.";
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message,
          nextStep: "Fix the invalid field and retry the request.",
        },
      },
      { status: 400 }
    );
  }

  console.error("Unhandled API error:", err);
  return NextResponse.json(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Something went wrong on our side.",
        nextStep: "Please retry in a moment.",
      },
    },
    { status: 500 }
  );
}
