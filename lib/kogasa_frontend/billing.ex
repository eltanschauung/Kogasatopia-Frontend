defmodule KogasaFrontend.Billing do
  def request(path, body, headers \\ []) do
    socket = System.get_env("KG_BILLING_SOCKET")

    with true <- is_binary(socket),
         {:ok, %{status: 200, body: data}} <-
           Req.post("http://localhost" <> path,
             unix_socket: socket,
             headers: headers,
             body: body,
             retry: false,
             redirect: false,
             receive_timeout: 20000
           ) do
      {:ok, data}
    else
      {:ok, %{status: 400}} -> :invalid
      _ -> :unavailable
    end
  end

  def member(id, op, opts \\ %{}) do
    request("/member", Jason.encode!(Map.merge(opts, %{steam: id, op: op})), [
      {"content-type", "application/json"}
    ])
  end
end
