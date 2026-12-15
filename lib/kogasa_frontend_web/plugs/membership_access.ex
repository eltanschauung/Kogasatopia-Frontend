defmodule KogasaFrontendWeb.Plugs.MembershipAccess do
  import Plug.Conn

  def init(opts), do: opts

  def call(conn, _) do
    with path when is_binary(path) <- System.get_env("KG_MEMBERSHIP_ALLOW_FILE"),
         {:ok, raw} <- File.read(path),
         {:ok, {_, _, _, _} = allowed} <-
           :inet.parse_ipv4strict_address(String.to_charlist(String.trim(raw))),
         ^allowed <- address(conn.remote_ip) do
      conn
    else
      _ ->
        conn
        |> put_resp_header("cache-control", "private, no-store")
        |> send_resp(403, "Membership preview is private.")
        |> halt()
    end
  end

  defp address({0, 0, 0, 0, 0, 65535, a, b}),
    do: {div(a, 256), rem(a, 256), div(b, 256), rem(b, 256)}

  defp address(ip), do: ip
end
