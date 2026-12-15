defmodule KogasaFrontendWeb.StripeHook do
  import Plug.Conn
  def init(opts), do: opts

  def call(%{request_path: "/donate/stripe", method: "POST"} = conn, _) do
    with [sig] <- get_req_header(conn, "stripe-signature"),
         {:ok, body, conn} <- read_body(conn, length: 512_000, read_length: 512_000) do
      status =
        case KogasaFrontend.Billing.request("/hook", body, [{"stripe-signature", sig}]) do
          {:ok, _} -> 200
          :invalid -> 400
          _ -> 503
        end

      conn |> send_resp(status, "") |> halt()
    else
      _ -> conn |> send_resp(400, "") |> halt()
    end
  end

  def call(conn, _), do: conn
end
