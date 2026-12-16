// FREE TRIAL — the page the emailed confirmation link opens. It may open on a different
// device than the one holding the deck, so it only confirms; the deck page unlocks itself.

import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CheckCircle2, Loader2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isTrialFailure, trialVerifyLink } from "@/lib/trial/api";

const TrialVerify = () => {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const [state, setState] = useState<"working" | "ok" | "error">("working");
  const [message, setMessage] = useState("");
  const [error_code, setCode] = useState("");

  useEffect(() => {
    if (!token) {
      setState("error");
      setMessage("This link isn't valid.");
      return;
    }
    let cancelled = false;
    trialVerifyLink(token).then((res) => {
      if (cancelled) return;
      if (!isTrialFailure(res)) setState("ok");
      else {
        setState("error");
        setMessage(res.error_message);
        setCode(res.error_code);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [token]);

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-4 text-center">
      {state === "working" && (
        <>
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          <p className="mt-4">Confirming your email…</p>
        </>
      )}
      {state === "ok" && (
        <>
          <CheckCircle2 className="h-10 w-10 text-emerald-600" />
          <h1 className="mt-4 text-2xl font-semibold">Email confirmed</h1>
          <p className="mt-2 text-muted-foreground">
            Your free PowerPoint download is unlocked. Go back to the page where your slides are open; it will update on its own.
            Using a different device? Open the same browser you uploaded from.
          </p>
          <Button asChild className="mt-6"><Link to="/try">Open my slides</Link></Button>
        </>
      )}
      {state === "error" && (
        <>
          <AlertTriangle className="h-10 w-10 text-amber-600" />
          <h1 className="mt-4 text-2xl font-semibold">We couldn't confirm that link</h1>
          <p className="mt-2 text-muted-foreground">{message}</p>
          <div className="mt-6 flex gap-2">
            <Button asChild variant="outline"><Link to="/try">Back to my slides</Link></Button>
            {(error_code === "GRANT_LIMIT" || error_code === "EMAIL_USED") && (
              <Button asChild><Link to="/signup">Create an account</Link></Button>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default TrialVerify;
